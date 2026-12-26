from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable

import httpx

from .segmenter import Segment

log = logging.getLogger(__name__)

MAX_RETRIES = 5
OnTranscribed = Callable[[str, Segment, str], Awaitable[None]]
OnQuotaExceeded = Callable[[str], Awaitable[None]]


class UtteranceSender:
    def __init__(
        self,
        backend_url: str,
        bot_token: str,
        *,
        on_transcribed: OnTranscribed | None = None,
        on_quota_exceeded: OnQuotaExceeded | None = None,
        client: httpx.AsyncClient | None = None,
        backoff_base: float = 0.5,
    ) -> None:
        self.backend_url = backend_url.rstrip("/")
        self.headers = {"Authorization": f"Bearer {bot_token}"}
        self.on_transcribed = on_transcribed
        self.on_quota_exceeded = on_quota_exceeded
        self.backoff_base = backoff_base
        self._client = client or httpx.AsyncClient(timeout=30.0)
        self._owns_client = client is None
        self._queue: asyncio.Queue[tuple[str, Segment] | None] = asyncio.Queue()
        self._quota_stopped: set[str] = set()
        self._worker: asyncio.Task[None] | None = None

    def start(self) -> None:
        if self._worker is None or self._worker.done():
            self._worker = asyncio.create_task(self._run())

    async def close(self) -> None:
        if self._worker and not self._worker.done():
            await self._queue.put(None)
            await self._worker
        if self._owns_client:
            await self._client.aclose()

    def enqueue(self, meeting_id: str, segment: Segment) -> None:
        if meeting_id in self._quota_stopped:
            return
        self._queue.put_nowait((meeting_id, segment))

    async def drain(self) -> None:
        await self._queue.join()

    async def create_meeting(
        self,
        *,
        guild_id: str,
        guild_name: str,
        channel_id: str,
        channel_name: str,
        started_by: str,
        language: str = "vi",
        participants: list[dict[str, str]],
    ) -> str:
        res = await self._client.post(
            f"{self.backend_url}/bot/v1/meetings",
            headers=self.headers,
            json={
                "guild_id": guild_id,
                "guild_name": guild_name,
                "channel_id": channel_id,
                "channel_name": channel_name,
                "started_by": started_by,
                "language": language,
                "participants": participants,
            },
        )
        res.raise_for_status()
        return str(res.json()["id"])

    async def send_participant(
        self,
        meeting_id: str,
        *,
        discord_id: str,
        display_name: str,
        action: str,
    ) -> None:
        res = await self._client.post(
            f"{self.backend_url}/bot/v1/meetings/{meeting_id}/participants",
            headers=self.headers,
            json={"discord_id": discord_id, "display_name": display_name, "action": action},
        )
        res.raise_for_status()

    async def end_meeting(self, meeting_id: str) -> None:
        res = await self._client.post(
            f"{self.backend_url}/bot/v1/meetings/{meeting_id}/end",
            headers=self.headers,
        )
        res.raise_for_status()

    async def _send_utterance(self, meeting_id: str, seg: Segment) -> None:
        if meeting_id in self._quota_stopped:
            return
        url = f"{self.backend_url}/bot/v1/meetings/{meeting_id}/utterances"
        files = {"audio": ("clip.wav", seg.wav_bytes, "audio/wav")}
        data = {
            "utteranceId": seg.utterance_id,
            "speakerId": seg.speaker_id,
            "speakerName": seg.speaker_name,
            "startedAt": seg.started_at,
            "endedAt": seg.ended_at,
        }
        for attempt in range(MAX_RETRIES):
            try:
                res = await self._client.post(url, headers=self.headers, files=files, data=data)
            except httpx.HTTPError as exc:
                log.warning(
                    "utterance upload error meeting=%s id=%s attempt=%d err=%s",
                    meeting_id,
                    seg.utterance_id,
                    attempt + 1,
                    exc,
                )
            else:
                if res.status_code in (200, 201):
                    text = str(res.json().get("utterance", {}).get("content", "")).strip()
                    if text and self.on_transcribed:
                        await self.on_transcribed(meeting_id, seg, text)
                    return
                if res.status_code == 429:
                    self._quota_stopped.add(meeting_id)
                    if self.on_quota_exceeded:
                        await self.on_quota_exceeded(meeting_id)
                    return
                if res.status_code != 503:
                    log.error(
                        "utterance rejected meeting=%s id=%s status=%d", meeting_id, seg.utterance_id, res.status_code
                    )
                    return
                log.warning("utterance 503 meeting=%s id=%s attempt=%d", meeting_id, seg.utterance_id, attempt + 1)

            if attempt < MAX_RETRIES - 1 and self.backoff_base > 0:
                await asyncio.sleep(self.backoff_base * (2**attempt))

    async def _run(self) -> None:
        while True:
            item = await self._queue.get()
            try:
                if item is None:
                    return
                meeting_id, seg = item
                await self._send_utterance(meeting_id, seg)
            except Exception:
                log.exception("unexpected error sending utterance")
            finally:
                self._queue.task_done()

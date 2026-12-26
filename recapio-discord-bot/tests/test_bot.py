from __future__ import annotations

import asyncio
import io
import wave
from datetime import datetime, timezone

import httpx
import numpy as np
from recapio_bot.commands import format_help_text
from recapio_bot.receiver import MeetingSink
from recapio_bot.segmenter import BYTES_PER_SEC_IN, SAMPLE_RATE_OUT, UtteranceSegmenter
from recapio_bot.sender import UtteranceSender


def _pcm_bytes(duration_sec: float, amp: int = 500) -> bytes:
    frames = int(48_000 * duration_sec)
    arr = np.full((frames, 2), amp, dtype="<i2")
    return arr.tobytes()


def test_segmenter_silence_max_short_and_wav_header() -> None:
    seg = UtteranceSegmenter(silence_sec=0.5, max_segment_sec=15.0, min_segment_sec=0.4)
    t0 = datetime(2026, 12, 26, 10, 0, 0, tzinfo=timezone.utc)

    # Short segment (<0.4s) dropped on silence flush.
    assert seg.push("u1", "Alice", _pcm_bytes(0.2), now_mono=0.0, now_utc=t0) == []
    assert seg.flush_idle(now_mono=0.6, now_utc=t0) == []

    # Low-amplitude background noise (RMS < 80) is dropped.
    assert seg.push("u1", "Alice", _pcm_bytes(1.0, amp=5), now_mono=0.8, now_utc=t0) == []
    assert seg.flush_idle(now_mono=1.5, now_utc=t0) == []

    # Normal segment cut after silence_sec, valid 16 kHz mono WAV.
    assert seg.push("u1", "Alice", _pcm_bytes(1.0), now_mono=1.0, now_utc=t0) == []
    assert seg.flush_idle(now_mono=1.3, now_utc=t0) == []
    out = seg.flush_idle(now_mono=1.6, now_utc=t0)
    assert len(out) == 1
    assert out[0].speaker_id == "u1"
    with wave.open(io.BytesIO(out[0].wav_bytes), "rb") as wf:
        assert wf.getnchannels() == 1
        assert wf.getsampwidth() == 2
        assert wf.getframerate() == SAMPLE_RATE_OUT
        assert wf.getnframes() == SAMPLE_RATE_OUT

    # Forced cut at max_segment_sec (15s).
    assert len(_pcm_bytes(15.0)) == 15 * BYTES_PER_SEC_IN
    forced = seg.push("u2", "Bob", _pcm_bytes(15.0), now_mono=2.0, now_utc=t0)
    assert len(forced) == 1
    assert forced[0].speaker_id == "u2"

    # flush_all drains remaining speakers.
    seg.push("u3", "Charlie", _pcm_bytes(0.5), now_mono=3.0, now_utc=t0)
    drained = seg.flush_all(now_utc=t0)
    assert [s.speaker_id for s in drained] == ["u3"]


def test_sender_retries_503_and_stops_on_429() -> None:
    async def run() -> None:
        attempts: list[str] = []
        transcribed: list[tuple[str, str]] = []
        quota_hits: list[str] = []

        def handler(req: httpx.Request) -> httpx.Response:
            body = req.content.decode("utf-8", errors="ignore")
            attempts.append(body)
            if len(attempts) == 1:
                return httpx.Response(503, json={"error": "temp"})
            if len(attempts) == 2:
                return httpx.Response(201, json={"utterance": {"content": "hello world"}})
            return httpx.Response(429, json={"error": "quota"})

        async def on_tx(mid: str, seg, text: str) -> None:
            transcribed.append((mid, text))

        async def on_quota(mid: str) -> None:
            quota_hits.append(mid)

        client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        sender = UtteranceSender(
            "https://example.test",
            "secret",
            on_transcribed=on_tx,
            on_quota_exceeded=on_quota,
            client=client,
            backoff_base=0.0,
        )
        sender.start()

        segmenter = UtteranceSegmenter(min_segment_sec=0.1)
        segmenter.push("u1", "Alice", _pcm_bytes(0.5))
        seg1 = segmenter.flush_all()[0]
        segmenter.push("u1", "Alice", _pcm_bytes(0.5))
        seg2 = segmenter.flush_all()[0]
        segmenter.push("u1", "Alice", _pcm_bytes(0.5))
        seg3 = segmenter.flush_all()[0]

        sender.enqueue("m1", seg1)
        await sender.drain()
        assert len(attempts) == 2
        assert seg1.utterance_id in attempts[0]
        assert seg1.utterance_id in attempts[1]
        assert transcribed == [("m1", "hello world")]

        sender.enqueue("m1", seg2)
        await sender.drain()
        assert quota_hits == ["m1"]

        # Subsequent utterance for quota-stopped meeting is skipped.
        sender.enqueue("m1", seg3)
        await sender.drain()
        assert len(attempts) == 3

        await sender.close()
        await client.aclose()

    asyncio.run(run())


def test_meeting_sink_accepts_voicedata_and_member() -> None:
    async def run() -> None:
        captured = []
        seg = UtteranceSegmenter(max_segment_sec=0.5, min_segment_sec=0.1)
        sink = MeetingSink("m1", seg, asyncio.get_running_loop(), lambda mid, s: captured.append((mid, s)))
        vd = type("VD", (), {"pcm": _pcm_bytes(0.5)})()
        member = type("Member", (), {"id": 123456, "display_name": "Alice"})()
        sink.write(vd, member)
        await asyncio.sleep(0)
        assert len(captured) == 1
        assert captured[0][0] == "m1"
        assert captured[0][1].speaker_id == "123456"
        assert captured[0][1].speaker_name == "Alice"

    asyncio.run(run())


def test_sender_create_meeting_sends_language() -> None:
    async def run() -> None:
        payloads: list[dict] = []

        def handler(req: httpx.Request) -> httpx.Response:
            import json

            payloads.append(json.loads(req.content.decode("utf-8")))
            return httpx.Response(201, json={"id": "m-en", "language": "en"})

        client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        sender = UtteranceSender("https://example.test", "secret", client=client, backoff_base=0.0)
        mid = await sender.create_meeting(
            guild_id="1",
            guild_name="G",
            channel_id="2",
            channel_name="C",
            started_by="3",
            language="en",
            participants=[],
        )
        assert mid == "m-en"
        assert payloads[0]["language"] == "en"
        await client.aclose()

    asyncio.run(run())


def test_format_help_text_lists_commands_and_url() -> None:
    text = format_help_text("https://example.test")
    assert "/record" in text
    assert "/stop" in text
    assert "/help" in text
    assert "https://example.test/main" in text

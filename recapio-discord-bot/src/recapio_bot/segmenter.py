from __future__ import annotations

import io
import time
import uuid
import wave
from dataclasses import dataclass
from datetime import datetime, timezone

import numpy as np

SAMPLE_RATE_IN = 48_000
CHANNELS_IN = 2
SAMPLE_WIDTH_IN = 2
BYTES_PER_SEC_IN = SAMPLE_RATE_IN * CHANNELS_IN * SAMPLE_WIDTH_IN
SAMPLE_RATE_OUT = 16_000
DECIMATE = SAMPLE_RATE_IN // SAMPLE_RATE_OUT


def pcm48k_stereo_to_wav16k_mono_bytes(pcm: bytes, *, min_rms: float = 0.0) -> bytes | None:
    # shortcut: [::3] decimation skips anti-alias filtering; swap to soxr/scipy if aliasing hurts Whisper.
    frame_bytes = CHANNELS_IN * SAMPLE_WIDTH_IN
    usable = len(pcm) - (len(pcm) % frame_bytes)
    mono = np.frombuffer(pcm[:usable], dtype="<i2").reshape(-1, CHANNELS_IN).mean(axis=1)
    if mono.size == 0:
        return None
    if min_rms > 0 and float(np.sqrt(np.mean(mono * mono))) < min_rms:
        return None
    peak = float(np.max(np.abs(mono)))
    if peak > 0:
        mono = mono * min(20_000.0 / peak, 10.0)
    down = np.clip(mono[::DECIMATE], -32768, 32767).astype("<i2")

    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE_OUT)
        wf.writeframes(down.tobytes())
    return buf.getvalue()


@dataclass(frozen=True)
class Segment:
    utterance_id: str
    speaker_id: str
    speaker_name: str
    started_at: str
    ended_at: str
    wav_bytes: bytes


@dataclass
class _SpeakerBuffer:
    speaker_name: str
    pcm: bytearray
    started_at: datetime
    last_voice_mono: float


class UtteranceSegmenter:
    def __init__(
        self,
        *,
        silence_sec: float = 1.0,
        max_segment_sec: float = 15.0,
        min_segment_sec: float = 0.4,
        min_rms: float = 80.0,
    ) -> None:
        self.silence_sec = silence_sec
        self.max_segment_sec = max_segment_sec
        self.min_segment_sec = min_segment_sec
        self.min_rms = min_rms
        self._buffers: dict[str, _SpeakerBuffer] = {}

    def _build(self, speaker_id: str, buf: _SpeakerBuffer, ended_at: datetime) -> Segment | None:
        duration_sec = len(buf.pcm) / BYTES_PER_SEC_IN
        if duration_sec < self.min_segment_sec:
            return None
        wav_bytes = pcm48k_stereo_to_wav16k_mono_bytes(bytes(buf.pcm), min_rms=self.min_rms)
        if wav_bytes is None:
            return None
        return Segment(
            utterance_id=str(uuid.uuid4()),
            speaker_id=speaker_id,
            speaker_name=buf.speaker_name,
            started_at=buf.started_at.isoformat(),
            ended_at=ended_at.isoformat(),
            wav_bytes=wav_bytes,
        )

    def push(
        self,
        speaker_id: str,
        speaker_name: str,
        pcm: bytes,
        *,
        now_mono: float | None = None,
        now_utc: datetime | None = None,
    ) -> list[Segment]:
        if not pcm:
            return []
        mono = time.monotonic() if now_mono is None else now_mono
        utc = datetime.now(timezone.utc) if now_utc is None else now_utc
        buf = self._buffers.get(speaker_id)
        if buf is None:
            buf = _SpeakerBuffer(speaker_name=speaker_name, pcm=bytearray(), started_at=utc, last_voice_mono=mono)
            self._buffers[speaker_id] = buf
        else:
            buf.speaker_name = speaker_name
            buf.last_voice_mono = mono
        buf.pcm.extend(pcm)

        max_bytes = int(self.max_segment_sec * BYTES_PER_SEC_IN)
        if len(buf.pcm) >= max_bytes:
            self._buffers.pop(speaker_id, None)
            seg = self._build(speaker_id, buf, utc)
            return [seg] if seg else []
        return []

    def flush_idle(
        self,
        *,
        now_mono: float | None = None,
        now_utc: datetime | None = None,
    ) -> list[Segment]:
        mono = time.monotonic() if now_mono is None else now_mono
        utc = datetime.now(timezone.utc) if now_utc is None else now_utc
        idle_ids = [sid for sid, buf in self._buffers.items() if mono - buf.last_voice_mono >= self.silence_sec]
        segments: list[Segment] = []
        for sid in idle_ids:
            buf = self._buffers.pop(sid)
            seg = self._build(sid, buf, utc)
            if seg:
                segments.append(seg)
        return segments

    def flush_all(self, *, now_utc: datetime | None = None) -> list[Segment]:
        utc = datetime.now(timezone.utc) if now_utc is None else now_utc
        items = list(self._buffers.items())
        self._buffers.clear()
        segments: list[Segment] = []
        for sid, buf in items:
            seg = self._build(sid, buf, utc)
            if seg:
                segments.append(seg)
        return segments

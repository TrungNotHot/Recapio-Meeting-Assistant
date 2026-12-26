from __future__ import annotations

import os
import sys
import tempfile
import wave
from datetime import datetime, timezone
from pathlib import Path

import discord
import numpy as np

RECORDINGS_DIR = Path(__file__).resolve().parent / "recordings"
SAMPLE_RATE_IN = 48_000
SAMPLE_RATE_OUT = 16_000
DECIMATE = SAMPLE_RATE_IN // SAMPLE_RATE_OUT


def pcm48k_stereo_to_wav16k_mono(pcm_bytes: bytes, out_path: Path) -> float:
    # shortcut: [::3] decimation skips anti-alias filtering; swap to soxr/scipy only if aliasing hurts Whisper.
    frame_bytes = 4  # 2 channels * int16
    usable = len(pcm_bytes) - (len(pcm_bytes) % frame_bytes)
    mono = np.frombuffer(pcm_bytes[:usable], dtype="<i2").reshape(-1, 2).mean(axis=1)
    down = np.clip(mono[::DECIMATE], -32768, 32767).astype("<i2")

    out_path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(out_path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE_OUT)
        wf.writeframes(down.tobytes())
    return len(down) / SAMPLE_RATE_OUT


class PerSpeakerSink(discord.sinks.Sink):
    def __init__(self) -> None:
        super().__init__()
        self.buffers: dict[int, bytearray] = {}

    def write(self, data: bytes, user: int) -> None:
        self.buffers.setdefault(user, bytearray()).extend(data)

    def cleanup(self) -> None:
        self.finished = True


def self_test() -> None:
    one_sec = np.zeros((SAMPLE_RATE_IN, 2), dtype="<i2")
    one_sec[:, 0] = 1000
    one_sec[:, 1] = -1000
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "test.wav"
        dur = pcm48k_stereo_to_wav16k_mono(one_sec.tobytes(), out)
        assert dur == 1.0, f"expected 1.0s, got {dur}"
        with wave.open(str(out), "rb") as wf:
            assert wf.getnchannels() == 1
            assert wf.getsampwidth() == 2
            assert wf.getframerate() == SAMPLE_RATE_OUT
            assert wf.getnframes() == SAMPLE_RATE_OUT
    print("self-test PASS")


def build_bot() -> discord.Bot:
    guild_id = os.environ.get("GUILD_ID")
    debug_guilds = [int(guild_id)] if guild_id else None
    bot = discord.Bot(debug_guilds=debug_guilds)
    active_sinks: dict[int, tuple[discord.VoiceClient, PerSpeakerSink, discord.abc.Messageable]] = {}

    async def on_recording_stopped(sink: PerSpeakerSink, channel: discord.abc.Messageable, guild_id: int) -> None:
        active_sinks.pop(guild_id, None)
        vc = sink.vc
        if vc and vc.is_connected():
            await vc.disconnect()

        ts = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        lines = []
        for user_id, buf in sink.buffers.items():
            if not buf:
                continue
            out = RECORDINGS_DIR / f"{ts}_{user_id}.wav"
            dur = pcm48k_stereo_to_wav16k_mono(bytes(buf), out)
            lines.append(f"- `{out.name}` ({dur:.2f}s, user `{user_id}`)")
        summary = "Da dung ghi:\n" + "\n".join(lines) if lines else "Da dung ghi (khong co audio nao duoc nhan)."
        await channel.send(summary)

    @bot.event
    async def on_ready() -> None:
        print(f"Bot ready: {bot.user} (guilds={len(bot.guilds)})")

    @bot.slash_command(description="Vao kenh voice va bat dau ghi tung nguoi (WAV 16kHz mono)")
    async def record(ctx: discord.ApplicationContext) -> None:
        if not ctx.author.voice or not ctx.author.voice.channel:
            await ctx.respond("Ban can vao mot kenh voice truoc.", ephemeral=True)
            return
        if ctx.guild_id in active_sinks:
            await ctx.respond("Dang ghi trong server nay roi.", ephemeral=True)
            return

        vc = await ctx.author.voice.channel.connect()
        sink = PerSpeakerSink()
        active_sinks[ctx.guild_id] = (vc, sink, ctx.channel)
        vc.start_recording(sink, on_recording_stopped, ctx.channel, ctx.guild_id)
        await ctx.respond(f"Bat dau ghi kenh **{ctx.author.voice.channel.name}**. Goi `/stop` de luu WAV.")

    @bot.slash_command(description="Dung ghi, roi kenh voice va luu file WAV tung nguoi")
    async def stop(ctx: discord.ApplicationContext) -> None:
        entry = active_sinks.get(ctx.guild_id)
        if not entry:
            await ctx.respond("Khong co phien ghi nao dang chay.", ephemeral=True)
            return
        vc, _, _ = entry
        await ctx.respond("Dang xu ly va luu file WAV...")
        vc.stop_recording()

    return bot


def main() -> None:
    if "--self-test" in sys.argv:
        self_test()
        return
    token = os.environ.get("DISCORD_TOKEN")
    if not token:
        sys.exit("Missing DISCORD_TOKEN env var")
    build_bot().run(token)


if __name__ == "__main__":
    main()

from __future__ import annotations

import asyncio
import logging
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

import discord

from .config import BotConfig
from .receiver import MeetingSink
from .segmenter import Segment, UtteranceSegmenter
from .sender import UtteranceSender

log = logging.getLogger(__name__)
MAX_THREAD_MSG_LEN = 1800


@dataclass
class ActiveMeeting:
    meeting_id: str
    guild_id: int
    channel_id: int
    vc: discord.VoiceClient
    segmenter: UtteranceSegmenter
    text_channel: discord.abc.Messageable
    transcript_target: discord.abc.Messageable
    thread: discord.Thread | None = None
    is_private_thread: bool = False
    last_speaker_id: str | None = None
    last_message: discord.Message | None = None
    last_text: str = ""


async def _create_transcript_thread(
    channel: discord.abc.Messageable,
    members: list[discord.Member],
) -> tuple[discord.Thread | None, bool]:
    title = f"Transcript – {datetime.now(timezone.utc).strftime('%d/%m %H:%M UTC')}"
    if not isinstance(channel, discord.TextChannel):
        return None, False
    try:
        thread = await channel.create_thread(name=title, type=discord.ChannelType.private_thread)
        for member in members:
            try:
                await thread.add_user(member)
            except discord.HTTPException:
                pass
        return thread, True
    except discord.HTTPException:
        pass
    try:
        thread = await channel.create_thread(name=title, type=discord.ChannelType.public_thread)
        return thread, False
    except discord.HTTPException:
        log.warning("could not create transcript thread in channel=%s", channel.id)
        return None, False


def format_help_text(frontend_url: str) -> str:
    return (
        "**Recapio Commands**\n"
        "- `/record [language]` — Join your voice channel and start transcribing "
        "(`Vietnamese (VN)` default, `English (EN)`, or `Auto-detect`). "
        "Run from a text channel to create a transcript thread.\n"
        "- `/stop` — Stop recording, flush pending audio, and end the meeting.\n"
        "- `/help` — Show this message.\n\n"
        f"**Web Workspace:** {frontend_url}/main\n"
        "Only people who joined the voice channel during the meeting can view its transcript. "
        "No audio is stored—only text."
    )


def build_bot(config: BotConfig) -> discord.Bot:
    intents = discord.Intents.default()
    intents.voice_states = True
    intents.guilds = True
    debug_guilds = [config.guild_id] if config.guild_id else None
    bot = discord.Bot(intents=intents, debug_guilds=debug_guilds)
    meetings: dict[int, ActiveMeeting] = {}
    meetings_by_id: dict[str, ActiveMeeting] = {}
    bg_tasks: list[asyncio.Task[None]] = []

    async def on_transcribed(meeting_id: str, seg: Segment, text: str) -> None:
        m = meetings_by_id.get(meeting_id)
        if not m:
            return
        prefix = f"**{seg.speaker_name}:** "
        if m.last_message and m.last_speaker_id == seg.speaker_id:
            merged = f"{m.last_text} {text}".strip()
            if len(prefix) + len(merged) <= MAX_THREAD_MSG_LEN:
                try:
                    await m.last_message.edit(content=f"{prefix}{merged}")
                    m.last_text = merged
                    return
                except discord.HTTPException:
                    pass
        try:
            msg = await m.transcript_target.send(f"{prefix}{text}"[:2000])
            m.last_message = msg
            m.last_speaker_id = seg.speaker_id
            m.last_text = text
        except discord.HTTPException:
            log.warning("failed posting transcript to thread meeting=%s", meeting_id)

    async def on_quota_exceeded(meeting_id: str) -> None:
        m = meetings_by_id.get(meeting_id)
        if m:
            await m.text_channel.send("Daily transcription quota reached (HTTP 429). Audio upload paused.")

    sender = UtteranceSender(
        config.backend_url,
        config.bot_token,
        on_transcribed=on_transcribed,
        on_quota_exceeded=on_quota_exceeded,
    )

    async def flush_loop() -> None:
        while True:
            await asyncio.sleep(0.25)
            for m in list(meetings.values()):
                for seg in m.segmenter.flush_idle():
                    sender.enqueue(m.meeting_id, seg)

    async def heartbeat_loop() -> None:
        health_path = Path(config.health_file)
        while True:
            try:
                health_path.write_text(str(int(time.time())), encoding="utf-8")
            except OSError:
                log.warning("could not write health file %s", health_path)
            await asyncio.sleep(10)

    @bot.event
    async def on_ready() -> None:
        sender.start()
        if not bg_tasks:
            bg_tasks.append(asyncio.create_task(flush_loop()))
            bg_tasks.append(asyncio.create_task(heartbeat_loop()))
        log.info("Recapio bot ready: %s (guilds=%d)", bot.user, len(bot.guilds))

    @bot.event
    async def on_voice_state_update(
        member: discord.Member,
        before: discord.VoiceState,
        after: discord.VoiceState,
    ) -> None:
        if member.bot:
            return
        m = meetings.get(member.guild.id)
        if not m:
            return
        before_id = before.channel.id if before.channel else None
        after_id = after.channel.id if after.channel else None
        if before_id == after_id:
            return
        try:
            if after_id == m.channel_id:
                await sender.send_participant(
                    m.meeting_id,
                    discord_id=str(member.id),
                    display_name=member.display_name,
                    action="join",
                )
                if m.is_private_thread and m.thread:
                    try:
                        await m.thread.add_user(member)
                    except discord.HTTPException:
                        pass
            elif before_id == m.channel_id:
                await sender.send_participant(
                    m.meeting_id,
                    discord_id=str(member.id),
                    display_name=member.display_name,
                    action="leave",
                )
        except Exception:
            log.exception("failed updating participant meeting=%s user=%s", m.meeting_id, member.id)

    async def on_recording_stopped(_sink: MeetingSink, _guild_id: int) -> None:
        pass

    @bot.slash_command(description="Join your voice channel and start recording")
    @discord.option(
        "language",
        description="Transcription language",
        choices=[
            discord.OptionChoice(name="Vietnamese (VN)", value="vi"),
            discord.OptionChoice(name="English (EN)", value="en"),
            discord.OptionChoice(name="Auto-detect", value="auto"),
        ],
        default="vi",
    )
    async def record(ctx: discord.ApplicationContext, language: str = "vi") -> None:
        if not ctx.author.voice or not ctx.author.voice.channel:
            await ctx.respond("Join a voice channel first.", ephemeral=True)
            return
        if ctx.guild_id in meetings:
            await ctx.respond("Already recording in this server.", ephemeral=True)
            return

        await ctx.defer()
        vc_channel = ctx.author.voice.channel
        members = [mem for mem in vc_channel.members if not mem.bot]
        participants = [{"discord_id": str(mem.id), "display_name": mem.display_name} for mem in members]

        meeting_id = await sender.create_meeting(
            guild_id=str(ctx.guild_id),
            guild_name=ctx.guild.name if ctx.guild else str(ctx.guild_id),
            channel_id=str(vc_channel.id),
            channel_name=vc_channel.name,
            started_by=str(ctx.author.id),
            language=language,
            participants=participants,
        )

        target_channel = vc_channel if isinstance(vc_channel, discord.VoiceChannel) else ctx.channel
        thread, is_private = await _create_transcript_thread(ctx.channel, members)
        vc = await vc_channel.connect()
        segmenter = UtteranceSegmenter(
            silence_sec=config.silence_sec,
            max_segment_sec=config.max_segment_sec,
            min_segment_sec=config.min_segment_sec,
        )
        active = ActiveMeeting(
            meeting_id=meeting_id,
            guild_id=ctx.guild_id,
            channel_id=vc_channel.id,
            vc=vc,
            segmenter=segmenter,
            text_channel=target_channel,
            transcript_target=thread or target_channel,
            thread=thread,
            is_private_thread=is_private,
        )
        meetings[ctx.guild_id] = active
        meetings_by_id[meeting_id] = active

        sink = MeetingSink(meeting_id, segmenter, asyncio.get_running_loop(), sender.enqueue)
        vc.start_recording(sink, on_recording_stopped, ctx.guild_id)

        where = f" in {thread.mention}" if thread else ""
        lang_label = {"vi": "VN", "en": "EN", "auto": "AUTO"}.get(language, language.upper())
        await ctx.followup.send(
            f"🔴 Recording **{vc_channel.name}** ({lang_label}){where}. Run `/stop` to finish.",
        )

    @bot.slash_command(description="Stop recording, flush pending audio, and end the meeting")
    async def stop(ctx: discord.ApplicationContext) -> None:
        m = meetings.pop(ctx.guild_id, None)
        if not m:
            await ctx.respond("No active recording in this server.", ephemeral=True)
            return
        await ctx.defer()
        if m.vc.is_recording():
            m.vc.stop_recording()
        for seg in m.segmenter.flush_all():
            sender.enqueue(m.meeting_id, seg)
        await sender.drain()
        meetings_by_id.pop(m.meeting_id, None)
        await sender.end_meeting(m.meeting_id)
        if m.vc.is_connected():
            await m.vc.disconnect()
        await ctx.followup.send(
            f"Meeting ended. View transcript at: {config.frontend_url}/main",
        )

    @bot.slash_command(description="Show Recapio bot commands and usage")
    async def help(ctx: discord.ApplicationContext) -> None:
        await ctx.respond(format_help_text(config.frontend_url), ephemeral=True)

    return bot

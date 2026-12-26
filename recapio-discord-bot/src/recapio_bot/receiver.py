from __future__ import annotations

import asyncio
from collections.abc import Callable

import discord

from .segmenter import Segment, UtteranceSegmenter


class MeetingSink(discord.sinks.Sink):
    def __init__(
        self,
        meeting_id: str,
        segmenter: UtteranceSegmenter,
        loop: asyncio.AbstractEventLoop,
        on_segment: Callable[[str, Segment], None],
    ) -> None:
        super().__init__()
        self.meeting_id = meeting_id
        self.segmenter = segmenter
        self.loop = loop
        self.on_segment = on_segment

    def write(self, data: object, user: object) -> None:
        # py-cord 2.8+ passes VoiceData (.pcm) and Member/User (.id).
        pcm = data.pcm if hasattr(data, "pcm") else data
        if not pcm:
            return
        user_id = str(user.id) if hasattr(user, "id") else str(user if user is not None else "0")
        display_name = getattr(user, "display_name", None) or getattr(user, "name", None) or user_id
        for seg in self.segmenter.push(user_id, display_name, pcm):
            self.loop.call_soon_threadsafe(self.on_segment, self.meeting_id, seg)

    def cleanup(self) -> None:
        self.finished = True

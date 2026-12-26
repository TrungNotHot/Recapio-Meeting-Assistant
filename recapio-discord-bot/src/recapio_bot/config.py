from __future__ import annotations

import os
from dataclasses import dataclass

DEFAULT_BACKEND_URL = "https://recapio-backend.trunghqsoft.workers.dev"
DEFAULT_FRONTEND_URL = "https://recapio-frontend.trunghqsoft.workers.dev"


@dataclass(frozen=True)
class BotConfig:
    discord_token: str
    bot_token: str
    backend_url: str = DEFAULT_BACKEND_URL
    frontend_url: str = DEFAULT_FRONTEND_URL
    guild_id: int | None = None
    silence_sec: float = 1.0
    max_segment_sec: float = 15.0
    min_segment_sec: float = 0.4
    health_file: str = "/tmp/bot-alive"

    @classmethod
    def from_env(cls) -> BotConfig:
        discord_token = os.environ.get("DISCORD_TOKEN", "").strip()
        if not discord_token:
            raise SystemExit("Missing DISCORD_TOKEN env var")
        bot_token = os.environ.get("BOT_TOKEN", "").strip()
        if not bot_token:
            raise SystemExit("Missing BOT_TOKEN env var")
        raw_guild = os.environ.get("GUILD_ID", "").strip()
        return cls(
            discord_token=discord_token,
            bot_token=bot_token,
            backend_url=os.environ.get("BACKEND_URL", DEFAULT_BACKEND_URL).rstrip("/"),
            frontend_url=os.environ.get("FRONTEND_URL", DEFAULT_FRONTEND_URL).rstrip("/"),
            guild_id=int(raw_guild) if raw_guild else None,
            silence_sec=float(os.environ.get("SILENCE_SEC", "1.0")),
            max_segment_sec=float(os.environ.get("MAX_SEGMENT_SEC", "15.0")),
            min_segment_sec=float(os.environ.get("MIN_SEGMENT_SEC", "0.4")),
            health_file=os.environ.get("HEALTH_FILE", "/tmp/bot-alive"),
        )

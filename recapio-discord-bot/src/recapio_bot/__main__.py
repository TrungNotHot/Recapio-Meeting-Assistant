from __future__ import annotations

import logging

from .commands import build_bot
from .config import BotConfig


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    config = BotConfig.from_env()
    build_bot(config).run(config.discord_token)


if __name__ == "__main__":
    main()

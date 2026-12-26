FROM python:3.12-slim

RUN apt-get update && apt-get install -y --no-install-recommends libopus0 git && rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv

WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev

COPY src ./src
RUN useradd -m -u 1000 bot && chown -R bot:bot /app
USER bot
ENV PYTHONPATH=/app/src

CMD [".venv/bin/python", "-m", "recapio_bot"]

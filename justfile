dev-be:
    cd recapio-backend && npm run dev

dev-be-docs:
    cd recapio-backend && npm run dev:docs

dev-fe:
    cd recapio-front-end && npm run dev

test:
    cd recapio-backend && npm test
    cd recapio-discord-bot && uv run pytest -v

cf-secrets:
    #!/usr/bin/env bash
    set -euo pipefail
    test -f .env || { echo "Missing root .env"; exit 1; }
    set -a && source .env && set +a
    cd recapio-backend
    for key in BOT_TOKEN DISCORD_CLIENT_ID DISCORD_CLIENT_SECRET DISCORD_REDIRECT_URI; do
        val="${!key:-}"
        if [ -n "$val" ]; then
            printf '%s' "$val" | npx --no-install wrangler secret put "$key"
        else
            echo "Skipping empty $key"
        fi
    done

db-migrate:
    cd recapio-backend && npx --no-install wrangler d1 migrations apply recapio-db --remote

deploy-be:
    cd recapio-backend && npm run deploy

deploy-fe:
    cd recapio-front-end && npm run deploy:cf

bot-run:
    #!/usr/bin/env bash
    set -euo pipefail
    test -f .env || { echo "Missing root .env"; exit 1; }
    pkill -f "python.*-m recapio_bot" 2>/dev/null || true
    set -a && source .env && set +a
    cd recapio-discord-bot && PYTHONPATH=src exec uv run python -m recapio_bot

bot-build:
    docker build -t recapio-bot:local recapio-discord-bot

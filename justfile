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

k8s-secret:
    #!/usr/bin/env bash
    set -euo pipefail
    test -f .env || { echo "Missing root .env"; exit 1; }
    set -a && source .env && set +a
    args=(--from-literal=DISCORD_TOKEN="${DISCORD_TOKEN:?missing DISCORD_TOKEN}" --from-literal=BOT_TOKEN="${BOT_TOKEN:?missing BOT_TOKEN}")
    if [ -n "${GUILD_ID:-}" ]; then
        args+=(--from-literal=GUILD_ID="$GUILD_ID")
    fi
    kubectl --context kind-recapio create namespace recapio --dry-run=client -o yaml | kubectl --context kind-recapio apply -f -
    kubectl --context kind-recapio -n recapio create secret generic recapio-bot-secret "${args[@]}" --dry-run=client -o yaml | kubectl --context kind-recapio apply -f -

bot-run:
    #!/usr/bin/env bash
    set -euo pipefail
    test -f .env || { echo "Missing root .env"; exit 1; }
    pkill -f "python.*-m recapio_bot" 2>/dev/null || true
    set -a && source .env && set +a
    cd recapio-discord-bot && PYTHONPATH=src exec uv run python -m recapio_bot

bot-build:
    docker build -t recapio-bot:local recapio-discord-bot

bot-up: bot-build
    #!/usr/bin/env bash
    set -euo pipefail
    kind load docker-image recapio-bot:local --name recapio
    kubectl --context kind-recapio apply -k deploy/k8s
    just k8s-secret

bot-down:
    kubectl --context kind-recapio delete -k deploy/k8s --ignore-not-found

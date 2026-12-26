"""Spike 1.1: Python Worker -> Workers AI Whisper -> D1 -> Durable Object WebSocket."""

import base64
import hmac
import json
from datetime import UTC, datetime
from urllib.parse import parse_qs, urlparse

from js import Uint8Array, WebSocketPair
from workers import DurableObject, Response, WorkerEntrypoint

MODEL = "@cf/openai/whisper-large-v3-turbo"
ROOM = "spike-room"
MAX_BODY = 1_000_000  # a 15 s 16 kHz mono 16-bit WAV is ~480 kB


def reply(data, status=200):
    return Response(
        json.dumps(data, ensure_ascii=False),
        status=status,
        headers={"content-type": "application/json"},
    )


class Default(WorkerEntrypoint):
    async def fetch(self, request):
        url = urlparse(request.url)
        route = (request.method, url.path)

        if route == ("GET", "/health"):
            return Response("ok")
        if route == ("GET", "/ws"):
            if (request.headers.get("Upgrade") or "").lower() != "websocket":
                return Response("expected websocket", status=426)
            return await self.env.ROOM.getByName(ROOM).fetch(request)
        if route == ("POST", "/utterance"):
            return await self.utterance(request, parse_qs(url.query))
        return Response("not found", status=404)

    async def utterance(self, request, query):
        token = getattr(self.env, "BOT_TOKEN", None)
        sent = request.headers.get("Authorization") or ""
        # no BOT_TOKEN configured => reject everything
        if not token or not hmac.compare_digest(sent.encode(), f"Bearer {token}".encode()):
            return reply({"error": "unauthorized"}, 401)

        length = int(request.headers.get("Content-Length") or 0)
        if not 0 < length <= MAX_BODY:
            return reply({"error": "body missing or too large"}, 413)

        # Read through the raw JS objects so the audio bytes stay out of Python memory.
        form = await request.js_object.formData()
        file, client_id = form.get("file"), form.get("client_id")
        if not isinstance(client_id, str) or not client_id or not hasattr(file, "arrayBuffer"):
            return reply({"error": "need multipart fields: file, client_id"}, 400)
        data = Uint8Array.new(await file.arrayBuffer())

        if query.get("b64") == ["py"]:  # comparison path: encode inside Python (WASM)
            audio = base64.b64encode(data.to_bytes()).decode()
        else:  # encode in V8
            audio = data.toBase64()

        result = await self.env.AI.run(MODEL, {"audio": audio})
        text = result["text"].strip()

        await (
            self.env.DB.prepare("INSERT OR IGNORE INTO spike_utterances (client_id, text, created_at) VALUES (?, ?, ?)")
            .bind(client_id, text, datetime.now(UTC).isoformat())
            .run()
        )

        payload = {"client_id": client_id, "text": text}
        await self.env.ROOM.getByName(ROOM).broadcast(json.dumps(payload, ensure_ascii=False))
        return reply(payload, 201)


class MeetingRoom(DurableObject):
    async def fetch(self, request):
        client, server = WebSocketPair.new().object_values()
        self.ctx.acceptWebSocket(server)  # hibernatable accept
        return Response(None, status=101, web_socket=client)

    async def broadcast(self, message):
        for ws in self.ctx.getWebSockets():
            try:
                ws.send(message)
            except Exception as exc:  # one dead socket must not block the others
                print("send failed:", exc)

    async def webSocketMessage(self, ws, message):
        pass  # clients only listen

    async def webSocketClose(self, ws, code, reason, was_clean):
        pass  # compatibility date >= 2026-04-07: runtime replies to Close itself

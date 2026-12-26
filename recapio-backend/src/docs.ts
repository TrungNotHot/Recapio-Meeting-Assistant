import type { Hono } from "hono";
import type { AppEnv } from "./types";

const OPENAPI_SPEC = {
  openapi: "3.1.0",
  info: {
    title: "Recapio Backend API",
    version: "0.3.0",
  },
  components: {
    securitySchemes: {
      BotBearer: { type: "http", scheme: "bearer" },
      SessionCookie: { type: "apiKey", in: "cookie", name: "recapio_session" },
    },
  },
  paths: {
    "/v1/health": {
      get: { summary: "Health check", responses: { "200": { description: "OK" } } },
    },
    "/v1/auth/login": {
      get: { summary: "Redirect to Discord OAuth2", responses: { "302": { description: "Redirect" } } },
    },
    "/v1/auth/callback": {
      get: {
        summary: "Discord OAuth2 callback",
        parameters: [
          { name: "code", in: "query", required: true, schema: { type: "string" } },
          { name: "state", in: "query", required: true, schema: { type: "string" } },
        ],
        responses: { "302": { description: "Session set" }, "400": { description: "Invalid state/code" } },
      },
    },
    "/v1/auth/me": {
      get: {
        summary: "Current authenticated user",
        security: [{ SessionCookie: [] }],
        responses: { "200": { description: "User info" }, "401": { description: "Unauthorized" } },
      },
    },
    "/v1/auth/logout": {
      post: { summary: "Clear session cookie", responses: { "200": { description: "OK" } } },
    },
    "/v1/meetings": {
      get: {
        summary: "List meetings the user participated in",
        security: [{ SessionCookie: [] }],
        responses: { "200": { description: "Meetings" }, "401": { description: "Unauthorized" } },
      },
    },
    "/v1/meetings/{id}": {
      patch: {
        summary: "Rename meeting title (creator only)",
        security: [{ SessionCookie: [] }],
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: { title: { type: "string", nullable: true, maxLength: 120 } },
              },
            },
          },
        },
        responses: {
          "200": { description: "Updated" },
          "400": { description: "Invalid title" },
          "401": { description: "Unauthorized" },
          "403": { description: "Forbidden" },
        },
      },
      delete: {
        summary: "Delete meeting (creator) or hide from list (participant)",
        security: [{ SessionCookie: [] }],
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: {
          "200": { description: "Deleted or hidden" },
          "401": { description: "Unauthorized" },
          "403": { description: "Forbidden" },
        },
      },
    },
    "/v1/meetings/{id}/utterances": {
      get: {
        summary: "List meeting utterances (sorted by started_at)",
        security: [{ SessionCookie: [] }],
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: {
          "200": { description: "Utterances" },
          "401": { description: "Unauthorized" },
          "403": { description: "Forbidden" },
        },
      },
    },
    "/v1/meetings/{id}/ws": {
      get: {
        summary: "WebSocket upgrade for live utterances",
        security: [{ SessionCookie: [] }],
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: {
          "101": { description: "Switching Protocols" },
          "401": { description: "Unauthorized" },
          "403": { description: "Forbidden" },
          "426": { description: "Upgrade Required" },
        },
      },
    },
    "/v1/meetings/{id}/summary": {
      get: {
        summary: "Get latest meeting summary",
        security: [{ SessionCookie: [] }],
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: {
          "200": { description: "Summary" },
          "401": { description: "Unauthorized" },
          "403": { description: "Forbidden" },
          "404": { description: "Not found" },
        },
      },
    },
    "/bot/v1/meetings": {
      post: {
        summary: "Create meeting and snapshot initial participants",
        security: [{ BotBearer: [] }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["guild_id", "channel_id", "started_by"],
                properties: {
                  guild_id: { type: "string" },
                  guild_name: { type: "string" },
                  channel_id: { type: "string" },
                  channel_name: { type: "string" },
                  started_by: { type: "string" },
                  language: { type: "string", enum: ["vi", "en", "auto"], default: "vi" },
                  participants: {
                    type: "array",
                    items: {
                      type: "object",
                      properties: {
                        discord_id: { type: "string" },
                        display_name: { type: "string" },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        responses: { "201": { description: "Created" }, "401": { description: "Unauthorized" } },
      },
    },
    "/bot/v1/meetings/{id}/participants": {
      post: {
        summary: "Record participant join or leave",
        security: [{ BotBearer: [] }],
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["discord_id", "action"],
                properties: {
                  discord_id: { type: "string" },
                  display_name: { type: "string" },
                  action: { type: "string", enum: ["join", "leave"] },
                  at: { type: "string" },
                },
              },
            },
          },
        },
        responses: { "200": { description: "OK" }, "401": { description: "Unauthorized" }, "404": { description: "Not found" } },
      },
    },
    "/bot/v1/meetings/{id}/utterances": {
      post: {
        summary: "Upload WAV utterance (max 2 MB), transcribe, store, broadcast",
        security: [{ BotBearer: [] }],
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        requestBody: {
          required: true,
          content: {
            "multipart/form-data": {
              schema: {
                type: "object",
                required: ["audio", "utteranceId", "speakerId", "startedAt", "endedAt"],
                properties: {
                  audio: { type: "string", format: "binary" },
                  utteranceId: { type: "string" },
                  speakerId: { type: "string" },
                  speakerName: { type: "string" },
                  startedAt: { type: "string" },
                  endedAt: { type: "string" },
                },
              },
            },
          },
        },
        responses: {
          "201": { description: "Created & broadcast" },
          "200": { description: "Duplicate ignored" },
          "401": { description: "Unauthorized" },
          "413": { description: "Payload too large" },
          "429": { description: "Quota exceeded" },
          "503": { description: "Transcriber error" },
        },
      },
    },
    "/bot/v1/meetings/{id}/end": {
      post: {
        summary: "End meeting",
        security: [{ BotBearer: [] }],
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "Ended" }, "401": { description: "Unauthorized" }, "404": { description: "Not found" } },
      },
    },
  },
};

// shortcut: loads Swagger UI from jsDelivr CDN (needs internet when opening local /docs); vendor assets if offline docs needed.
const SWAGGER_HTML = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Recapio API Docs</title>
    <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui.css" />
  </head>
  <body>
    <div id="swagger-ui"></div>
    <script src="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
    <script>
      window.onload = () => {
        SwaggerUIBundle({ url: "/openapi.json", dom_id: "#swagger-ui" });
      };
    </script>
  </body>
</html>`;

export function registerDocsRoutes(app: Hono<AppEnv>): void {
  app.get("/openapi.json", (c) => {
    if (c.env.ENABLE_DOCS !== "true") return c.notFound();
    return c.json(OPENAPI_SPEC);
  });

  app.get("/docs", (c) => {
    if (c.env.ENABLE_DOCS !== "true") return c.notFound();
    return c.html(SWAGGER_HTML);
  });
}

import type { Hono } from "hono";
import { requireParticipant, requireUser } from "../auth";
import type { AppEnv } from "../types";

export function registerWebRoutes(app: Hono<AppEnv>): void {
  app.get("/v1/health", (c) => c.json({ ok: true }));

  app.get("/v1/meetings", requireUser, async (c) => {
    const user = c.get("user");
    const { results } = await c.env.DB.prepare(
      `SELECT m.id, m.guild_id, m.guild_name, m.channel_id, m.channel_name,
              m.started_by, m.status, m.started_at, m.ended_at
       FROM meetings m
       INNER JOIN participants p ON p.meeting_id = m.id
       WHERE p.discord_id = ?
       ORDER BY m.started_at DESC`,
    )
      .bind(user.discord_id)
      .all();
    return c.json({ meetings: results });
  });

  app.get("/v1/meetings/:id/utterances", requireUser, requireParticipant, async (c) => {
    const meetingId = c.req.param("id");
    const { results } = await c.env.DB.prepare(
      `SELECT u.id, u.client_id, u.meeting_id, u.speaker_id, u.content, u.started_at, u.ended_at,
              p.display_name AS speaker_name
       FROM utterances u
       LEFT JOIN participants p ON p.meeting_id = u.meeting_id AND p.discord_id = u.speaker_id
       WHERE u.meeting_id = ?
       ORDER BY u.started_at ASC`,
    )
      .bind(meetingId)
      .all();
    return c.json({ utterances: results });
  });

  app.get("/v1/meetings/:id/ws", requireUser, requireParticipant, async (c) => {
    if (c.req.header("Upgrade")?.toLowerCase() !== "websocket") {
      return c.json({ error: "Expected WebSocket upgrade" }, 426);
    }
    const meetingId = c.req.param("id");
    const room = c.env.MEETING_ROOM.get(c.env.MEETING_ROOM.idFromName(meetingId));
    return room.fetch(c.req.raw);
  });

  app.get("/v1/meetings/:id/summary", requireUser, requireParticipant, async (c) => {
    const meetingId = c.req.param("id");
    const summary = await c.env.DB.prepare(
      `SELECT id, meeting_id, content, model, created_at
       FROM summaries
       WHERE meeting_id = ?
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
    )
      .bind(meetingId)
      .first();
    if (!summary) return c.json({ error: "Summary not found" }, 404);
    return c.json({ summary });
  });
}

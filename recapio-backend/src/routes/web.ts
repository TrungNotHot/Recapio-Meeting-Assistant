import type { Hono } from "hono";
import { requireParticipant, requireUser } from "../auth";
import type { AppEnv } from "../types";

export function registerWebRoutes(app: Hono<AppEnv>): void {
  app.get("/v1/health", (c) => c.json({ ok: true }));

  app.get("/v1/meetings", requireUser, async (c) => {
    const user = c.get("user");
    const { results } = await c.env.DB.prepare(
      `SELECT m.id, m.title, m.guild_id, m.guild_name, m.channel_id, m.channel_name,
              m.started_by, m.language, m.status, m.started_at, m.ended_at,
              (SELECT COUNT(*) FROM participants p2 WHERE p2.meeting_id = m.id) AS participant_count,
              (SELECT COUNT(*) FROM utterances u2 WHERE u2.meeting_id = m.id) AS utterance_count
       FROM meetings m
       INNER JOIN participants p ON p.meeting_id = m.id
       WHERE p.discord_id = ?
       ORDER BY m.started_at DESC`,
    )
      .bind(user.discord_id)
      .all();
    return c.json({ meetings: results });
  });

  app.patch("/v1/meetings/:id", requireUser, requireParticipant, async (c) => {
    const meetingId = c.req.param("id");
    const user = c.get("user");
    const meeting = await c.env.DB.prepare("SELECT started_by FROM meetings WHERE id = ?")
      .bind(meetingId)
      .first<{ started_by: string }>();
    if (!meeting) return c.json({ error: "Meeting not found" }, 404);
    if (meeting.started_by !== user.discord_id) {
      return c.json({ error: "Only the meeting creator can rename this meeting" }, 403);
    }

    const body = (await c.req.json().catch(() => null)) as { title?: string | null } | null;
    const raw = typeof body?.title === "string" ? body.title.trim() : "";
    if (raw.length > 120) {
      return c.json({ error: "Title must be 120 characters or fewer" }, 400);
    }
    const title = raw || null;
    await c.env.DB.prepare("UPDATE meetings SET title = ? WHERE id = ?")
      .bind(title, meetingId)
      .run();
    return c.json({ id: meetingId, title });
  });

  app.delete("/v1/meetings/:id", requireUser, requireParticipant, async (c) => {
    const meetingId = c.req.param("id");
    const user = c.get("user");
    const meeting = await c.env.DB.prepare("SELECT started_by FROM meetings WHERE id = ?")
      .bind(meetingId)
      .first<{ started_by: string }>();
    if (!meeting) return c.json({ error: "Meeting not found" }, 404);

    if (meeting.started_by === user.discord_id) {
      await c.env.DB.batch([
        c.env.DB.prepare("DELETE FROM summaries WHERE meeting_id = ?").bind(meetingId),
        c.env.DB.prepare("DELETE FROM utterances WHERE meeting_id = ?").bind(meetingId),
        c.env.DB.prepare("DELETE FROM participants WHERE meeting_id = ?").bind(meetingId),
        c.env.DB.prepare("DELETE FROM meetings WHERE id = ?").bind(meetingId),
      ]);
      return c.json({ id: meetingId, action: "deleted" });
    }

    await c.env.DB.prepare("DELETE FROM participants WHERE meeting_id = ? AND discord_id = ?")
      .bind(meetingId, user.discord_id)
      .run();
    return c.json({ id: meetingId, action: "hidden" });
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

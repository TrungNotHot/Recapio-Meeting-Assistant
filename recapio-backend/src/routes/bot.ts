import type { Hono } from "hono";
import { requireBot } from "../auth";
import { TranscribeError, type Transcriber } from "../transcribe";
import type { AppEnv, Env } from "../types";

const MAX_UTTERANCE_BYTES = 2 * 1024 * 1024;
const VALID_LANGUAGES = new Set(["vi", "en", "auto"]);

interface ParticipantInput {
  discord_id: string;
  display_name: string;
}

interface CreateMeetingBody {
  guild_id?: string;
  guild_name?: string;
  channel_id?: string;
  channel_name?: string;
  started_by?: string;
  language?: string;
  participants?: ParticipantInput[];
}

interface ParticipantEventBody {
  discord_id?: string;
  display_name?: string;
  action?: "join" | "leave";
  at?: string;
}

export function registerBotRoutes(
  app: Hono<AppEnv>,
  getTranscriber: (env: Env) => Transcriber,
): void {
  app.use("/bot/v1/*", requireBot);

  app.post("/bot/v1/meetings", async (c) => {
    const body = (await c.req.json().catch(() => null)) as CreateMeetingBody | null;
    if (!body?.guild_id || !body.channel_id || !body.started_by) {
      return c.json({ error: "guild_id, channel_id, started_by are required" }, 400);
    }
    const language = (body.language ?? "vi").toLowerCase();
    if (!VALID_LANGUAGES.has(language)) {
      return c.json({ error: "language must be one of: vi, en, auto" }, 400);
    }
    const id = crypto.randomUUID();
    const startedAt = new Date().toISOString();

    const stmts: D1PreparedStatement[] = [
      c.env.DB.prepare(
        `INSERT INTO meetings (id, guild_id, guild_name, channel_id, channel_name, started_by, language, status, started_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'recording', ?)`,
      ).bind(
        id,
        String(body.guild_id),
        body.guild_name ?? null,
        String(body.channel_id),
        body.channel_name ?? null,
        String(body.started_by),
        language,
        startedAt,
      ),
    ];

    for (const p of body.participants ?? []) {
      if (!p.discord_id) continue;
      stmts.push(
        c.env.DB.prepare(
          `INSERT OR IGNORE INTO participants (meeting_id, discord_id, display_name, first_joined_at)
           VALUES (?, ?, ?, ?)`,
        ).bind(id, String(p.discord_id), p.display_name || String(p.discord_id), startedAt),
      );
    }

    await c.env.DB.batch(stmts);
    return c.json({ id, status: "recording", language, started_at: startedAt }, 201);
  });

  app.post("/bot/v1/meetings/:id/participants", async (c) => {
    const meetingId = c.req.param("id");
    const body = (await c.req.json().catch(() => null)) as ParticipantEventBody | null;
    if (!body?.discord_id || (body.action !== "join" && body.action !== "leave")) {
      return c.json({ error: "discord_id and action (join|leave) are required" }, 400);
    }
    const meeting = await c.env.DB.prepare("SELECT id FROM meetings WHERE id = ?")
      .bind(meetingId)
      .first();
    if (!meeting) return c.json({ error: "Meeting not found" }, 404);

    const discordId = String(body.discord_id);
    const displayName = body.display_name || discordId;
    const at = body.at ?? new Date().toISOString();

    if (body.action === "join") {
      await c.env.DB.prepare(
        `INSERT INTO participants (meeting_id, discord_id, display_name, first_joined_at, last_left_at)
         VALUES (?, ?, ?, ?, NULL)
         ON CONFLICT(meeting_id, discord_id) DO UPDATE SET
           display_name = excluded.display_name,
           last_left_at = NULL`,
      )
        .bind(meetingId, discordId, displayName, at)
        .run();
    } else {
      await c.env.DB.prepare(
        `INSERT INTO participants (meeting_id, discord_id, display_name, first_joined_at, last_left_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(meeting_id, discord_id) DO UPDATE SET
           display_name = excluded.display_name,
           last_left_at = excluded.last_left_at`,
      )
        .bind(meetingId, discordId, displayName, at, at)
        .run();
    }
    return c.json({ ok: true });
  });

  app.post("/bot/v1/meetings/:id/utterances", async (c) => {
    const meetingId = c.req.param("id");
    const contentLength = Number(c.req.header("Content-Length") ?? "0");
    if (contentLength > MAX_UTTERANCE_BYTES) {
      return c.json({ error: "Payload too large" }, 413);
    }
    const rawBody = await c.req.raw.arrayBuffer();
    if (rawBody.byteLength > MAX_UTTERANCE_BYTES) {
      return c.json({ error: "Payload too large" }, 413);
    }

    const form = await new Response(rawBody, { headers: c.req.raw.headers }).formData().catch(() => null);
    if (!form) return c.json({ error: "Expected multipart/form-data" }, 400);

    const audio = form.get("audio") as unknown;
    const utteranceId = form.get("utteranceId");
    const speakerId = form.get("speakerId");
    const speakerName = form.get("speakerName");
    const startedAt = form.get("startedAt");
    const endedAt = form.get("endedAt");

    if (
      !audio ||
      typeof audio !== "object" ||
      !("arrayBuffer" in audio) ||
      typeof (audio as Blob).arrayBuffer !== "function" ||
      typeof utteranceId !== "string" ||
      !utteranceId ||
      typeof speakerId !== "string" ||
      !speakerId ||
      typeof startedAt !== "string" ||
      !startedAt ||
      typeof endedAt !== "string" ||
      !endedAt
    ) {
      return c.json({ error: "audio, utteranceId, speakerId, startedAt, endedAt are required" }, 400);
    }

    const meeting = await c.env.DB.prepare("SELECT id, language FROM meetings WHERE id = ?")
      .bind(meetingId)
      .first<{ id: string; language: string }>();
    if (!meeting) return c.json({ error: "Meeting not found" }, 404);

    const existing = await c.env.DB.prepare(
      `SELECT id, client_id, meeting_id, speaker_id, content, started_at, ended_at
       FROM utterances WHERE client_id = ?`,
    )
      .bind(utteranceId)
      .first();
    if (existing) {
      return c.json({ utterance: existing, duplicate: true }, 200);
    }

    let text: string;
    try {
      const audioBytes = new Uint8Array(await (audio as Blob).arrayBuffer());
      text = await getTranscriber(c.env).transcribe(audioBytes, meeting.language);
    } catch (err) {
      if (err instanceof TranscribeError) {
        return c.json({ error: err.message }, err.status);
      }
      return c.json({ error: err instanceof Error ? err.message : "Transcription failed" }, 503);
    }

    const resolvedName = typeof speakerName === "string" && speakerName ? speakerName : speakerId;
    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT OR IGNORE INTO participants (meeting_id, discord_id, display_name, first_joined_at)
         VALUES (?, ?, ?, ?)`,
      ).bind(meetingId, speakerId, resolvedName, startedAt),
      c.env.DB.prepare(
        `INSERT OR IGNORE INTO utterances (client_id, meeting_id, speaker_id, content, started_at, ended_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).bind(utteranceId, meetingId, speakerId, text, startedAt, endedAt),
    ]);

    const utterance = await c.env.DB.prepare(
      `SELECT u.id, u.client_id, u.meeting_id, u.speaker_id, u.content, u.started_at, u.ended_at,
              p.display_name AS speaker_name
       FROM utterances u
       LEFT JOIN participants p ON p.meeting_id = u.meeting_id AND p.discord_id = u.speaker_id
       WHERE u.client_id = ?`,
    )
      .bind(utteranceId)
      .first();

    const room = c.env.MEETING_ROOM.get(c.env.MEETING_ROOM.idFromName(meetingId));
    await room.fetch("https://meeting-room/broadcast", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "utterance", utterance }),
    });

    return c.json({ utterance }, 201);
  });

  app.post("/bot/v1/meetings/:id/end", async (c) => {
    const meetingId = c.req.param("id");
    const meeting = await c.env.DB.prepare("SELECT id, ended_at FROM meetings WHERE id = ?")
      .bind(meetingId)
      .first<{ id: string; ended_at: string | null }>();
    if (!meeting) return c.json({ error: "Meeting not found" }, 404);

    const endedAt = meeting.ended_at ?? new Date().toISOString();
    await c.env.DB.prepare(
      "UPDATE meetings SET status = 'ended', ended_at = COALESCE(ended_at, ?) WHERE id = ?",
    )
      .bind(endedAt, meetingId)
      .run();

    return c.json({ id: meetingId, status: "ended", ended_at: endedAt });
  });
}

import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { SESSION_COOKIE, signJwt } from "../src/auth";
import { createApp } from "../src/index";
import { TranscribeError, type Transcriber } from "../src/transcribe";

const BOT_AUTH = { Authorization: `Bearer ${env.BOT_TOKEN}` };

async function userCookie(discordId: string, username: string): Promise<Record<string, string>> {
  const jwt = await signJwt({ discord_id: discordId, username }, env.JWT_SECRET);
  return { Cookie: `${SESSION_COOKIE}=${jwt}` };
}

function utteranceForm(opts: {
  utteranceId: string;
  speakerId: string;
  speakerName?: string;
  startedAt: string;
  endedAt: string;
  bytes?: number;
}): FormData {
  const fd = new FormData();
  const payload = new Uint8Array(opts.bytes ?? 32);
  fd.append("audio", new File([payload], "clip.wav", { type: "audio/wav" }));
  fd.append("utteranceId", opts.utteranceId);
  fd.append("speakerId", opts.speakerId);
  if (opts.speakerName) fd.append("speakerName", opts.speakerName);
  fd.append("startedAt", opts.startedAt);
  fd.append("endedAt", opts.endedAt);
  return fd;
}

describe("recapio-backend", () => {
  beforeAll(async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  });

  it("health is public and auth rejects missing/wrong credentials", async () => {
    const app = createApp();
    expect((await app.fetch(new Request("https://test/v1/health"), env)).status).toBe(200);
    expect(
      (
        await app.fetch(
          new Request("https://test/bot/v1/meetings", { method: "POST", body: "{}" }),
          env,
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await app.fetch(
          new Request("https://test/bot/v1/meetings", {
            method: "POST",
            headers: { Authorization: "Bearer wrong" },
            body: "{}",
          }),
          env,
        )
      ).status,
    ).toBe(401);
    expect((await app.fetch(new Request("https://test/v1/meetings"), env)).status).toBe(401);
  });

  it("exposes /docs and /openapi.json only when ENABLE_DOCS=true", async () => {
    const app = createApp();
    expect((await app.fetch(new Request("https://test/docs"), env)).status).toBe(404);
    expect((await app.fetch(new Request("https://test/openapi.json"), env)).status).toBe(404);

    const docsEnv = { ...env, ENABLE_DOCS: "true" };
    const docsRes = await app.fetch(new Request("https://test/docs"), docsEnv);
    expect(docsRes.status).toBe(200);
    expect(await docsRes.text()).toContain("SwaggerUIBundle");

    const specRes = await app.fetch(new Request("https://test/openapi.json"), docsEnv);
    expect(specRes.status).toBe(200);
    const spec = (await specRes.json()) as { openapi: string; paths: Record<string, unknown> };
    expect(spec.openapi).toBe("3.1.0");
    expect(spec.paths["/v1/health"]).toBeDefined();
    expect(spec.paths["/bot/v1/meetings"]).toBeDefined();
  });

  it("enforces meeting lifecycle, participant access, dedup, ordering, and WS broadcast", async () => {
    let transcribeCalls = 0;
    const fakeTranscriber: Transcriber = {
      async transcribe() {
        transcribeCalls++;
        return `line-${transcribeCalls}`;
      },
    };
    const app = createApp({ getTranscriber: () => fakeTranscriber });

    // Create meeting with Alice only (no row in `users` required).
    const createRes = await app.fetch(
      new Request("https://test/bot/v1/meetings", {
        method: "POST",
        headers: { ...BOT_AUTH, "Content-Type": "application/json" },
        body: JSON.stringify({
          guild_id: "111111111111111111",
          guild_name: "Test Guild",
          channel_id: "222222222222222222",
          channel_name: "general-voice",
          started_by: "900000000000000001",
          participants: [{ discord_id: "900000000000000001", display_name: "Alice" }],
        }),
      }),
      env,
    );
    expect(createRes.status).toBe(201);
    const { id: meetingId } = (await createRes.json()) as { id: string };

    // Bob joins then leaves via participant endpoint.
    const joinRes = await app.fetch(
      new Request(`https://test/bot/v1/meetings/${meetingId}/participants`, {
        method: "POST",
        headers: { ...BOT_AUTH, "Content-Type": "application/json" },
        body: JSON.stringify({
          discord_id: "900000000000000002",
          display_name: "Bob",
          action: "join",
        }),
      }),
      env,
    );
    expect(joinRes.status).toBe(200);
    const leaveRes = await app.fetch(
      new Request(`https://test/bot/v1/meetings/${meetingId}/participants`, {
        method: "POST",
        headers: { ...BOT_AUTH, "Content-Type": "application/json" },
        body: JSON.stringify({
          discord_id: "900000000000000002",
          display_name: "Bob",
          action: "leave",
        }),
      }),
      env,
    );
    expect(leaveRes.status).toBe(200);

    // Outsider Eve gets 403 on utterances, ws, and summary.
    const eveHeaders = await userCookie("900000000000000099", "Eve");
    expect(
      (
        await app.fetch(
          new Request(`https://test/v1/meetings/${meetingId}/utterances`, { headers: eveHeaders }),
          env,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.fetch(
          new Request(`https://test/v1/meetings/${meetingId}/ws`, {
            headers: { ...eveHeaders, Upgrade: "websocket" },
          }),
          env,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.fetch(
          new Request(`https://test/v1/meetings/${meetingId}/summary`, { headers: eveHeaders }),
          env,
        )
      ).status,
    ).toBe(403);

    // Alice and Bob both connect to MeetingRoom WebSocket.
    const aliceHeaders = await userCookie("900000000000000001", "Alice");
    const bobHeaders = await userCookie("900000000000000002", "Bob");

    const ws1Res = await app.fetch(
      new Request(`https://test/v1/meetings/${meetingId}/ws`, {
        headers: { ...aliceHeaders, Upgrade: "websocket" },
      }),
      env,
    );
    const ws2Res = await app.fetch(
      new Request(`https://test/v1/meetings/${meetingId}/ws`, {
        headers: { ...bobHeaders, Upgrade: "websocket" },
      }),
      env,
    );
    expect(ws1Res.status).toBe(101);
    expect(ws2Res.status).toBe(101);

    const ws1 = ws1Res.webSocket!;
    const ws2 = ws2Res.webSocket!;
    ws1.accept();
    ws2.accept();
    const got1 = new Promise<string>((resolve) =>
      ws1.addEventListener("message", (e) => resolve(String(e.data)), { once: true }),
    );
    const got2 = new Promise<string>((resolve) =>
      ws2.addEventListener("message", (e) => resolve(String(e.data)), { once: true }),
    );

    // Post later utterance first from an unseen speaker Charlie (defensive participant upsert).
    const u2Res = await app.fetch(
      new Request(`https://test/bot/v1/meetings/${meetingId}/utterances`, {
        method: "POST",
        headers: BOT_AUTH,
        body: utteranceForm({
          utteranceId: "u-later",
          speakerId: "900000000000000003",
          speakerName: "Charlie",
          startedAt: "2026-12-26T10:00:10.000Z",
          endedAt: "2026-12-26T10:00:12.000Z",
        }),
      }),
      env,
    );
    expect(u2Res.status).toBe(201);

    // Both WebSockets receive the broadcast.
    const [m1, m2] = await Promise.all([got1, got2]);
    expect(JSON.parse(m1).utterance.client_id).toBe("u-later");
    expect(JSON.parse(m2).utterance.speaker_name).toBe("Charlie");
    ws1.close();
    ws2.close();

    // Charlie now has participant access thanks to defensive upsert.
    const charlieHeaders = await userCookie("900000000000000003", "Charlie");
    expect(
      (
        await app.fetch(
          new Request(`https://test/v1/meetings/${meetingId}/utterances`, {
            headers: charlieHeaders,
          }),
          env,
        )
      ).status,
    ).toBe(200);

    // Retry same utteranceId returns 200 duplicate without re-calling transcriber.
    const dupRes = await app.fetch(
      new Request(`https://test/bot/v1/meetings/${meetingId}/utterances`, {
        method: "POST",
        headers: BOT_AUTH,
        body: utteranceForm({
          utteranceId: "u-later",
          speakerId: "900000000000000003",
          startedAt: "2026-12-26T10:00:10.000Z",
          endedAt: "2026-12-26T10:00:12.000Z",
        }),
      }),
      env,
    );
    expect(dupRes.status).toBe(200);
    expect(((await dupRes.json()) as { duplicate: boolean }).duplicate).toBe(true);
    expect(transcribeCalls).toBe(1);

    // Post earlier utterance out of order.
    const u1Res = await app.fetch(
      new Request(`https://test/bot/v1/meetings/${meetingId}/utterances`, {
        method: "POST",
        headers: BOT_AUTH,
        body: utteranceForm({
          utteranceId: "u-earlier",
          speakerId: "900000000000000001",
          startedAt: "2026-12-26T10:00:01.000Z",
          endedAt: "2026-12-26T10:00:03.000Z",
        }),
      }),
      env,
    );
    expect(u1Res.status).toBe(201);

    // List utterances returns ascending started_at order.
    const listRes = await app.fetch(
      new Request(`https://test/v1/meetings/${meetingId}/utterances`, { headers: aliceHeaders }),
      env,
    );
    expect(listRes.status).toBe(200);
    const { utterances } = (await listRes.json()) as { utterances: Array<{ client_id: string }> };
    expect(utterances.map((u) => u.client_id)).toEqual(["u-earlier", "u-later"]);

    // End meeting transitions status to ended.
    const endRes = await app.fetch(
      new Request(`https://test/bot/v1/meetings/${meetingId}/end`, {
        method: "POST",
        headers: BOT_AUTH,
      }),
      env,
    );
    expect(endRes.status).toBe(200);
    expect(((await endRes.json()) as { status: string }).status).toBe("ended");

    // Alice sees meeting in /v1/meetings with ended status.
    const meetingsRes = await app.fetch(
      new Request("https://test/v1/meetings", { headers: aliceHeaders }),
      env,
    );
    const { meetings } = (await meetingsRes.json()) as {
      meetings: Array<{ id: string; status: string }>;
    };
    expect(meetings.find((m) => m.id === meetingId)?.status).toBe("ended");
  });

  it("maps transcriber errors to 429/503 and rejects payloads over 2 MB with 413", async () => {
    const createMeeting = async () => {
      const app = createApp();
      const res = await app.fetch(
        new Request("https://test/bot/v1/meetings", {
          method: "POST",
          headers: { ...BOT_AUTH, "Content-Type": "application/json" },
          body: JSON.stringify({
            guild_id: "111",
            channel_id: "222",
            started_by: "333",
          }),
        }),
        env,
      );
      return ((await res.json()) as { id: string }).id;
    };
    const meetingId = await createMeeting();

    const app429 = createApp({
      getTranscriber: () => ({
        async transcribe() {
          throw new TranscribeError(429, "quota exceeded");
        },
      }),
    });
    const res429 = await app429.fetch(
      new Request(`https://test/bot/v1/meetings/${meetingId}/utterances`, {
        method: "POST",
        headers: BOT_AUTH,
        body: utteranceForm({
          utteranceId: "u-429",
          speakerId: "333",
          startedAt: "2026-12-26T10:00:00.000Z",
          endedAt: "2026-12-26T10:00:01.000Z",
        }),
      }),
      env,
    );
    expect(res429.status).toBe(429);

    const app503 = createApp({
      getTranscriber: () => ({
        async transcribe() {
          throw new TranscribeError(503, "temporary failure");
        },
      }),
    });
    const res503 = await app503.fetch(
      new Request(`https://test/bot/v1/meetings/${meetingId}/utterances`, {
        method: "POST",
        headers: BOT_AUTH,
        body: utteranceForm({
          utteranceId: "u-503",
          speakerId: "333",
          startedAt: "2026-12-26T10:00:00.000Z",
          endedAt: "2026-12-26T10:00:01.000Z",
        }),
      }),
      env,
    );
    expect(res503.status).toBe(503);

    const res413 = await app503.fetch(
      new Request(`https://test/bot/v1/meetings/${meetingId}/utterances`, {
        method: "POST",
        headers: BOT_AUTH,
        body: utteranceForm({
          utteranceId: "u-413",
          speakerId: "333",
          startedAt: "2026-12-26T10:00:00.000Z",
          endedAt: "2026-12-26T10:00:01.000Z",
          bytes: 2 * 1024 * 1024 + 10,
        }),
      }),
      env,
    );
    expect(res413.status).toBe(413);
  });

  it("supports creator rename and option-A delete/hide behavior", async () => {
    const app = createApp({
      getTranscriber: () => ({
        async transcribe() {
          return "hello";
        },
      }),
    });
    const createRes = await app.fetch(
      new Request("https://test/bot/v1/meetings", {
        method: "POST",
        headers: { ...BOT_AUTH, "Content-Type": "application/json" },
        body: JSON.stringify({
          guild_id: "10",
          channel_id: "20",
          channel_name: "standup",
          started_by: "owner-1",
          participants: [
            { discord_id: "owner-1", display_name: "Owner" },
            { discord_id: "guest-1", display_name: "Guest" },
          ],
        }),
      }),
      env,
    );
    const { id: meetingId } = (await createRes.json()) as { id: string };

    await app.fetch(
      new Request(`https://test/bot/v1/meetings/${meetingId}/utterances`, {
        method: "POST",
        headers: BOT_AUTH,
        body: utteranceForm({
          utteranceId: "u-del-1",
          speakerId: "owner-1",
          startedAt: "2026-12-26T11:00:00.000Z",
          endedAt: "2026-12-26T11:00:02.000Z",
        }),
      }),
      env,
    );

    const ownerHeaders = await userCookie("owner-1", "Owner");
    const guestHeaders = await userCookie("guest-1", "Guest");

    // Non-owner cannot rename.
    expect(
      (
        await app.fetch(
          new Request(`https://test/v1/meetings/${meetingId}`, {
            method: "PATCH",
            headers: { ...guestHeaders, "Content-Type": "application/json" },
            body: JSON.stringify({ title: "Nope" }),
          }),
          env,
        )
      ).status,
    ).toBe(403);

    // Owner renames meeting.
    const renameRes = await app.fetch(
      new Request(`https://test/v1/meetings/${meetingId}`, {
        method: "PATCH",
        headers: { ...ownerHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ title: "  Daily 26/12  " }),
      }),
      env,
    );
    expect(renameRes.status).toBe(200);
    expect(((await renameRes.json()) as { title: string }).title).toBe("Daily 26/12");

    // Guest DELETE hides meeting only for guest.
    const hideRes = await app.fetch(
      new Request(`https://test/v1/meetings/${meetingId}`, {
        method: "DELETE",
        headers: guestHeaders,
      }),
      env,
    );
    expect(hideRes.status).toBe(200);
    expect(((await hideRes.json()) as { action: string }).action).toBe("hidden");
    expect(
      (
        await app.fetch(
          new Request(`https://test/v1/meetings/${meetingId}/utterances`, { headers: guestHeaders }),
          env,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.fetch(
          new Request(`https://test/v1/meetings/${meetingId}/utterances`, { headers: ownerHeaders }),
          env,
        )
      ).status,
    ).toBe(200);

    // Owner DELETE hard-deletes meeting and child utterances.
    const delRes = await app.fetch(
      new Request(`https://test/v1/meetings/${meetingId}`, {
        method: "DELETE",
        headers: ownerHeaders,
      }),
      env,
    );
    expect(delRes.status).toBe(200);
    expect(((await delRes.json()) as { action: string }).action).toBe("deleted");
    expect(
      await env.DB.prepare("SELECT id FROM meetings WHERE id = ?").bind(meetingId).first(),
    ).toBeNull();
    expect(
      await env.DB.prepare("SELECT id FROM utterances WHERE meeting_id = ?").bind(meetingId).first(),
    ).toBeNull();
  });

  it("stores meeting language, forwards it to transcriber, and rejects invalid values", async () => {
    const seenLanguages: Array<string | undefined> = [];
    const app = createApp({
      getTranscriber: () => ({
        async transcribe(_audio, language) {
          seenLanguages.push(language);
          return "hello world";
        },
      }),
    });

    const badRes = await app.fetch(
      new Request("https://test/bot/v1/meetings", {
        method: "POST",
        headers: { ...BOT_AUTH, "Content-Type": "application/json" },
        body: JSON.stringify({
          guild_id: "10",
          channel_id: "20",
          started_by: "lang-owner",
          language: "fr",
        }),
      }),
      env,
    );
    expect(badRes.status).toBe(400);

    const createRes = await app.fetch(
      new Request("https://test/bot/v1/meetings", {
        method: "POST",
        headers: { ...BOT_AUTH, "Content-Type": "application/json" },
        body: JSON.stringify({
          guild_id: "10",
          channel_id: "20",
          started_by: "lang-owner",
          language: "en",
          participants: [{ discord_id: "lang-owner", display_name: "Owner" }],
        }),
      }),
      env,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: string; language: string };
    expect(created.language).toBe("en");

    await app.fetch(
      new Request(`https://test/bot/v1/meetings/${created.id}/utterances`, {
        method: "POST",
        headers: BOT_AUTH,
        body: utteranceForm({
          utteranceId: "u-lang-en",
          speakerId: "lang-owner",
          startedAt: "2026-12-26T12:00:00.000Z",
          endedAt: "2026-12-26T12:00:02.000Z",
        }),
      }),
      env,
    );
    expect(seenLanguages).toEqual(["en"]);

    const ownerHeaders = await userCookie("lang-owner", "Owner");
    const listRes = await app.fetch(
      new Request("https://test/v1/meetings", { headers: ownerHeaders }),
      env,
    );
    const { meetings } = (await listRes.json()) as {
      meetings: Array<{ id: string; language: string }>;
    };
    expect(meetings.find((m) => m.id === created.id)?.language).toBe("en");
  });
});

import type { Context, Hono, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { AppEnv, AuthUser } from "./types";

const SESSION_COOKIE = "recapio_session";
const OAUTH_STATE_COOKIE = "oauth_state";
const SESSION_TTL_SEC = 60 * 60 * 24 * 7;
const encoder = new TextEncoder();

function base64UrlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(str: string): Uint8Array {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(str.length / 4) * 4, "=");
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

async function safeEqual(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  const ba = new Uint8Array(ha);
  const bb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < ba.length; i++) diff |= ba[i] ^ bb[i];
  return diff === 0;
}

export async function signJwt(payload: AuthUser, secret: string, ttlSec = SESSION_TTL_SEC): Promise<string> {
  const header = base64UrlEncode(encoder.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const body = base64UrlEncode(encoder.encode(JSON.stringify({ ...payload, exp })));
  const data = `${header}.${body}`;
  const key = await importHmacKey(secret);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(data)));
  return `${data}.${base64UrlEncode(sig)}`;
}

export async function verifyJwt(token: string, secret: string): Promise<AuthUser | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  try {
    const key = await importHmacKey(secret);
    const ok = await crypto.subtle.verify(
      "HMAC",
      key,
      base64UrlDecode(sig),
      encoder.encode(`${header}.${body}`),
    );
    if (!ok) return null;
    const claims = JSON.parse(new TextDecoder().decode(base64UrlDecode(body))) as AuthUser & { exp?: number };
    if (!claims.discord_id || !claims.username || typeof claims.exp !== "number") return null;
    if (claims.exp <= Math.floor(Date.now() / 1000)) return null;
    return { discord_id: String(claims.discord_id), username: claims.username };
  } catch {
    return null;
  }
}

function isHttps(c: Context<AppEnv>): boolean {
  return new URL(c.req.url).protocol === "https:";
}

export const requireBot: MiddlewareHandler<AppEnv> = async (c, next) => {
  const expected = c.env.BOT_TOKEN;
  if (!expected) return c.json({ error: "BOT_TOKEN not configured" }, 500);
  const auth = c.req.header("Authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return c.json({ error: "Unauthorized" }, 401);
  const provided = auth.slice(7);
  if (!(await safeEqual(provided, expected))) return c.json({ error: "Unauthorized" }, 401);
  await next();
};

export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  const secret = c.env.JWT_SECRET;
  if (!secret) return c.json({ error: "JWT_SECRET not configured" }, 500);
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return c.json({ error: "Unauthorized" }, 401);
  const user = await verifyJwt(token, secret);
  if (!user) return c.json({ error: "Unauthorized" }, 401);
  c.set("user", user);
  await next();
};

export const requireParticipant: MiddlewareHandler<AppEnv> = async (c, next) => {
  const meetingId = c.req.param("id");
  const user = c.get("user");
  const row = await c.env.DB.prepare(
    "SELECT 1 FROM participants WHERE meeting_id = ? AND discord_id = ?",
  )
    .bind(meetingId, user.discord_id)
    .first();
  if (!row) return c.json({ error: "Forbidden" }, 403);
  await next();
};

export function registerAuthRoutes(app: Hono<AppEnv>): void {
  app.get("/v1/auth/login", (c) => {
    const { DISCORD_CLIENT_ID: clientId, DISCORD_REDIRECT_URI: redirectUri } = c.env;
    if (!clientId || !redirectUri) {
      return c.json({ error: "Discord OAuth not configured" }, 500);
    }
    const state = crypto.randomUUID();
    setCookie(c, OAUTH_STATE_COOKIE, state, {
      httpOnly: true,
      sameSite: "Lax",
      secure: isHttps(c),
      path: "/",
      maxAge: 300,
    });
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "identify",
      state,
    });
    return c.redirect(`https://discord.com/oauth2/authorize?${params.toString()}`, 302);
  });

  app.get("/v1/auth/callback", async (c) => {
    const {
      DISCORD_CLIENT_ID: clientId,
      DISCORD_CLIENT_SECRET: clientSecret,
      DISCORD_REDIRECT_URI: redirectUri,
      JWT_SECRET: jwtSecret,
    } = c.env;
    if (!clientId || !clientSecret || !redirectUri || !jwtSecret) {
      return c.json({ error: "Discord OAuth not configured" }, 500);
    }
    const code = c.req.query("code");
    const state = c.req.query("state");
    const expectedState = getCookie(c, OAUTH_STATE_COOKIE);
    deleteCookie(c, OAUTH_STATE_COOKIE, { path: "/" });
    if (!code || !state || !expectedState || !(await safeEqual(state, expectedState))) {
      return c.json({ error: "Invalid OAuth state or code" }, 400);
    }

    const tokenRes = await fetch("https://discord.com/api/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
      }),
    });
    if (!tokenRes.ok) return c.json({ error: "OAuth token exchange failed" }, 502);
    const tokenJson = (await tokenRes.json()) as { access_token?: string };
    if (!tokenJson.access_token) return c.json({ error: "OAuth token missing" }, 502);

    const meRes = await fetch("https://discord.com/api/users/@me", {
      headers: { Authorization: `Bearer ${tokenJson.access_token}` },
    });
    if (!meRes.ok) return c.json({ error: "Failed to fetch Discord user" }, 502);
    const me = (await meRes.json()) as {
      id: string;
      username: string;
      global_name?: string | null;
      avatar?: string | null;
    };
    const discordId = String(me.id);
    const username = me.global_name || me.username;
    const avatarUrl = me.avatar
      ? `https://cdn.discordapp.com/avatars/${discordId}/${me.avatar}.png`
      : null;
    const now = new Date().toISOString();

    await c.env.DB.prepare(
      `INSERT INTO users (discord_id, username, avatar_url, created_at, last_login_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(discord_id) DO UPDATE SET
         username = excluded.username,
         avatar_url = excluded.avatar_url,
         last_login_at = excluded.last_login_at`,
    )
      .bind(discordId, username, avatarUrl, now, now)
      .run();

    const jwt = await signJwt({ discord_id: discordId, username }, jwtSecret);
    setCookie(c, SESSION_COOKIE, jwt, {
      httpOnly: true,
      sameSite: "Lax",
      secure: isHttps(c),
      path: "/",
      maxAge: SESSION_TTL_SEC,
    });
    return c.redirect("/", 302);
  });

  app.get("/v1/auth/me", requireUser, (c) => {
    return c.json(c.get("user"));
  });

  app.post("/v1/auth/logout", (c) => {
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.json({ ok: true });
  });
}

export { SESSION_COOKIE };

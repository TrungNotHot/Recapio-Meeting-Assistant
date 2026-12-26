export interface Env {
  DB: D1Database;
  AI: Ai;
  MEETING_ROOM: DurableObjectNamespace;
  BOT_TOKEN: string;
  JWT_SECRET: string;
  DISCORD_CLIENT_ID?: string;
  DISCORD_CLIENT_SECRET?: string;
  DISCORD_REDIRECT_URI?: string;
  WHISPER_MODEL?: string;
  WHISPER_LANGUAGE?: string;
  ENABLE_DOCS?: string;
}

export interface AuthUser {
  discord_id: string;
  username: string;
}

export type AppEnv = {
  Bindings: Env;
  Variables: {
    user: AuthUser;
  };
};

import { Hono } from "hono";
import { registerAuthRoutes } from "./auth";
import { registerDocsRoutes } from "./docs";
import { MeetingRoom } from "./meeting-room";
import { registerBotRoutes } from "./routes/bot";
import { registerWebRoutes } from "./routes/web";
import { WorkersAiTranscriber, type Transcriber } from "./transcribe";
import type { AppEnv, Env } from "./types";

const DEFAULT_WHISPER_MODEL = "@cf/openai/whisper-large-v3-turbo";

export interface AppOptions {
  getTranscriber?: (env: Env) => Transcriber;
}

export function createApp(options: AppOptions = {}): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const getTranscriber =
    options.getTranscriber ??
    ((env: Env) =>
      new WorkersAiTranscriber(
        env.AI,
        env.WHISPER_MODEL || DEFAULT_WHISPER_MODEL,
        env.WHISPER_LANGUAGE,
      ));

  registerDocsRoutes(app);
  registerAuthRoutes(app);
  registerBotRoutes(app, getTranscriber);
  registerWebRoutes(app);

  return app;
}

const app = createApp();

export default app;
export { MeetingRoom };

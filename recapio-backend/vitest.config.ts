import path from "node:path";
import { defineWorkersConfig, readD1Migrations } from "@cloudflare/vitest-pool-workers/config";

export default defineWorkersConfig(async () => {
  const migrations = await readD1Migrations(path.join(__dirname, "migrations"));
  return {
    test: {
      poolOptions: {
        workers: {
          isolatedStorage: false,
          wrangler: { configPath: "./wrangler.jsonc" },
          miniflare: {
            bindings: {
              BOT_TOKEN: "test-bot-token",
              JWT_SECRET: "test-jwt-secret",
              TEST_MIGRATIONS: migrations,
            },
          },
        },
      },
    },
  };
});

import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(import.meta.dirname, "migrations"));
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            DEV_MODE: "1",
            GITHUB_APP_CLIENT_ID: "Iv1.test",
            GITHUB_APP_CLIENT_SECRET: "test-client-secret",
            GITHUB_APP_SLUG: "mental-test",
            GITHUB_WEBHOOK_SECRET: "test-webhook-secret",
            // A fixed test key (32 bytes of 0x07). Production uses a Worker secret.
            GITHUB_TOKEN_KEY: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=",
            // .test hosts never resolve, so a call the fake does not intercept fails loudly.
            GITHUB_WEB_BASE: "https://github.test",
            GITHUB_API_BASE: "https://api.github.test",
          },
        },
      }),
    ],
    test: { include: ["test/**/*.test.ts"], setupFiles: ["./test/apply-migrations.ts"] },
  };
});

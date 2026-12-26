import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

describe("D1 control plane", () => {
  it("rejects a duplicate normalized email", async () => {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO accounts (id, created_at) VALUES ('a1', 1), ('a2', 1)"),
      env.DB.prepare(
        "INSERT INTO account_emails (email_norm, account_id) VALUES ('x@example.com', 'a1')",
      ),
    ]);
    await expect(
      env.DB.prepare(
        "INSERT INTO account_emails (email_norm, account_id) VALUES ('x@example.com', 'a2')",
      ).run(),
    ).rejects.toThrow(/UNIQUE/i);
  });

  it("rejects an entitlement with an unknown owner_type", async () => {
    await expect(
      env.DB.prepare(
        "INSERT INTO entitlements (owner_type, owner_id, feature, source, starts_at) VALUES ('org', 'o1', 'pro', 'grant', 1)",
      ).run(),
    ).rejects.toThrow(/CHECK/i);
  });

  it("enforces foreign keys", async () => {
    await expect(
      env.DB.prepare("INSERT INTO project_origins (project_id, origin_norm) VALUES ('missing', 'a.b/c')").run(),
    ).rejects.toThrow(/FOREIGN KEY/i);
  });
});

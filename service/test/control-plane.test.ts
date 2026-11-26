import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const TABLES = [
  "accounts",
  "account_emails",
  "login_links",
  "sessions",
  "devices",
  "device_codes",
  "teams",
  "team_members",
  "projects",
  "project_origins",
  "project_members",
  "invites",
  "join_tickets",
  "entitlements",
  "audit_log",
];

describe("D1 control plane", () => {
  it("creates every control-plane table", async () => {
    const { results } = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table'",
    ).all<{ name: string }>();
    const names = results.map((r) => r.name);
    for (const table of TABLES) expect(names, table).toContain(table);
  });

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

  it("enforces foreign keys on team_members", async () => {
    await env.DB.prepare("INSERT INTO accounts (id, created_at) VALUES ('a3', 1)").run();
    await expect(
      env.DB.prepare(
        "INSERT INTO team_members (team_id, account_id, role, status, joined_at) VALUES ('missing-team', 'a3', 'member', 'active', 1)",
      ).run(),
    ).rejects.toThrow(/FOREIGN KEY/i);
  });
});

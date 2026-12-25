import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import migration from "../migrations/0015_github_identity.sql?raw";
import { account, createTeam, db, grantPro, newProject, unique } from "./helpers";

/** Runs the rebuild section of 0015 again on a populated database, as D1 would on live data. */
async function rerunRebuild() {
  const statements = migration
    .slice(migration.indexOf("-- @rebuild"))
    .split("\n")
    .filter((l) => !l.trim().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  await env.DB.batch(statements.map((s) => env.DB.prepare(s)));
}

describe("migration 0015 (platform identity)", () => {
  it("rebuilds entitlements without losing a row, its id or its note", async () => {
    const owner = await account();
    const teamId = await createTeam(owner.session);
    await db().prepare("UPDATE entitlements SET note = 'comp' WHERE owner_id = ?").bind(owner.session.accountId).run();
    await grantPro("team", teamId);
    const read = async () => (await db().prepare("SELECT rowid, * FROM entitlements ORDER BY rowid").all()).results;
    const before = await read();
    expect(before.length).toBeGreaterThan(1);

    await rerunRebuild();

    expect(await read()).toEqual(before);
    expect((await db().prepare("SELECT name FROM sqlite_master WHERE name LIKE '\\_%' ESCAPE '\\'").all()).results).toEqual([]);
    await db().prepare("INSERT INTO entitlements (owner_type, owner_id, feature, source, starts_at) VALUES ('repository', 'repo_77', 'pro', 'grant', 1)").run();
  });

  it("keeps a project when its repository row goes", async () => {
    const { device } = await account();
    const project = await newProject(device.token, "repo", `github.com/acme/solo-${unique()}`);
    const repo = `repo_${unique()}`;
    await db().prepare("INSERT INTO repositories (id, provider, host, provider_repo_id, full_name, owner_id, updated_at) VALUES (?, 'github', 'github.com', ?, 'acme/solo', '42', 1)")
      .bind(repo, unique())
      .run();
    await db().prepare("UPDATE projects SET repository_id = ? WHERE id = ?").bind(repo, project).run();
    await db().prepare("DELETE FROM repositories WHERE id = ?").bind(repo).run();
    expect(await db().prepare("SELECT repository_id FROM projects WHERE id = ?").bind(project).first()).toEqual({ repository_id: null });
  });

  it("allows one account for each platform user, and removes the connection with the account", async () => {
    const a = await account();
    const b = await account();
    const connect = (accountId: string, userId: string) =>
      db().prepare("INSERT INTO connections (account_id, provider, host, provider_user_id, login, updated_at) VALUES (?, 'gitlab', 'gitlab.com', ?, 'x', 1)")
        .bind(accountId, userId)
        .run();
    const userId = unique();
    await connect(a.session.accountId, userId);
    await expect(connect(b.session.accountId, userId)).rejects.toThrow(/UNIQUE/);
    await expect(connect(a.session.accountId, unique())).rejects.toThrow(/UNIQUE/);
    await db().prepare("DELETE FROM accounts WHERE id = ?").bind(a.session.accountId).run();
    await connect(b.session.accountId, userId);
  });

  it("removes the tables and columns of the older ways to sign in", async () => {
    const names = (await db().prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all<{ name: string }>()).results.map((r) => r.name);
    for (const gone of ["login_links", "webauthn_credentials", "webauthn_challenges", "account_merges", "account_merge_spaces"]) expect(names).not.toContain(gone);
    const columns = (await db().prepare("PRAGMA table_info(accounts)").all<{ name: string }>()).results.map((c) => c.name);
    expect(columns).not.toContain("recovery_hash");
    expect(columns).not.toContain("merging_at");
  });
});

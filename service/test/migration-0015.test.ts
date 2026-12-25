import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import migration from "../migrations/0015_github_identity.sql?raw";
import { account, addToTeam, admit, createTeam, createTeamProject, db, grantPro, newProject, unique } from "./helpers";

const count = async (sql: string, ...args: unknown[]) =>
  (await db().prepare(sql).bind(...args).first<{ n: number }>())!.n;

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

describe("migration 0015 (GitHub identity)", () => {
  it("rebuilds projects and entitlements without losing a child row", async () => {
    const owner = await account();
    const member = await account();
    const teamId = await createTeam(owner.session);
    await addToTeam(teamId, member.session.accountId);
    const teamProject = await createTeamProject(owner.session, teamId, `keep-${unique()}`, `github.com/acme/keep-${unique()}`);
    await admit(teamId, teamProject, member.session.accountId);
    await db().prepare("UPDATE project_members SET status = 'removed', had_access = 1 WHERE project_id = ? AND account_id = ?")
      .bind(teamProject, member.session.accountId)
      .run();
    const personal = await newProject(owner.device.token, "repo", `github.com/acme/solo-${unique()}`);
    const ticket = `jt_${unique()}`;
    await db().prepare("INSERT INTO join_tickets (id, account_id, project_id, code_hash, expires_at) VALUES (?, ?, ?, ?, ?)")
      .bind(ticket, owner.session.accountId, teamProject, `h-${unique()}`, Date.now() + 60_000)
      .run();
    const codeHash = `dc-${unique()}`;
    await db().prepare("INSERT INTO device_codes (device_code_hash, user_code, status, join_ticket_id, expires_at) VALUES (?, ?, 'pending', ?, ?)")
      .bind(codeHash, `UC-${unique()}`, ticket, Date.now() + 60_000)
      .run();
    await db().prepare("UPDATE entitlements SET note = 'comp' WHERE owner_id = ?").bind(owner.session.accountId).run();
    await grantPro("team", teamId);

    const tables = ["projects", "project_origins", "project_members", "join_tickets", "entitlements"];
    const before = Object.fromEntries(await Promise.all(tables.map(async (t) => [t, await count(`SELECT COUNT(*) AS n FROM ${t}`)])));
    const rowids = (await db().prepare("SELECT rowid, owner_id FROM entitlements ORDER BY rowid").all()).results;

    await rerunRebuild();

    for (const t of tables) expect(await count(`SELECT COUNT(*) AS n FROM ${t}`), t).toBe(before[t]);
    expect((await db().prepare("SELECT rowid, owner_id FROM entitlements ORDER BY rowid").all()).results).toEqual(rowids);
    expect(await db().prepare("SELECT join_ticket_id FROM device_codes WHERE device_code_hash = ?").bind(codeHash).first()).toEqual({ join_ticket_id: ticket });
    expect(await db().prepare("SELECT status, had_access FROM project_members WHERE project_id = ? AND account_id = ?").bind(teamProject, member.session.accountId).first())
      .toEqual({ status: "removed", had_access: 1 });
    expect(await db().prepare("SELECT note FROM entitlements WHERE owner_id = ?").bind(owner.session.accountId).first()).toEqual({ note: "comp" });
    expect(await count("SELECT COUNT(*) AS n FROM projects WHERE id = ?", personal)).toBe(1);
    expect((await db().prepare("SELECT name FROM sqlite_master WHERE name LIKE '\\_%' ESCAPE '\\'").all()).results).toEqual([]);

    for (const child of ["project_origins", "project_members", "join_tickets"]) {
      const fk = (await db().prepare(`PRAGMA foreign_key_list(${child})`).all<any>()).results;
      expect(fk.some((k: any) => k.table === "projects" && k.on_delete === "CASCADE"), child).toBe(true);
    }
    const indexes = (await db().prepare("PRAGMA index_list(projects)").all<any>()).results.map((i: any) => i.name).sort();
    expect(indexes).toEqual(expect.arrayContaining(["projects_github_repo", "projects_one_personal", "projects_owner"]));

    // Cascades from projects still reach the children after the rebuild.
    await db().prepare("DELETE FROM projects WHERE id = ?").bind(teamProject).run();
    expect(await count("SELECT COUNT(*) AS n FROM project_origins WHERE project_id = ?", teamProject)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM join_tickets WHERE id = ?", ticket)).toBe(0);
  });

  it("accepts the new owner types and enforces the new unique indexes", async () => {
    const now = Date.now();
    const id = `prj_${unique()}`;
    await db().prepare("INSERT INTO projects (id, owner_type, owner_id, name, kind, created_at, github_repo_id) VALUES (?, 'github', '42', 'acme/app', 'repo', ?, 9001)")
      .bind(id, now)
      .run();
    await expect(
      db().prepare("INSERT INTO projects (id, owner_type, owner_id, name, kind, created_at, github_repo_id) VALUES (?, 'github', '42', 'dup', 'repo', ?, 9001)")
        .bind(`prj_${unique()}`, now)
        .run(),
    ).rejects.toThrow(/UNIQUE/);
    await db().prepare("UPDATE projects SET deleted_at = ? WHERE id = ?").bind(now, id).run();
    await db().prepare("INSERT INTO projects (id, owner_type, owner_id, name, kind, created_at, github_repo_id) VALUES (?, 'github', '42', 'again', 'repo', ?, 9001)")
      .bind(`prj_${unique()}`, now)
      .run();
    await expect(
      db().prepare("INSERT INTO projects (id, owner_type, owner_id, name, kind, created_at) VALUES (?, 'org', '42', 'x', 'repo', ?)").bind(`prj_${unique()}`, now).run(),
    ).rejects.toThrow(/CHECK/);
    await db().prepare("INSERT INTO entitlements (owner_type, owner_id, feature, source, starts_at) VALUES ('github_owner', '77', 'pro', 'grant', 1)").run();

    const a = await account();
    const b = await account();
    await db().prepare("UPDATE accounts SET github_user_id = 555 WHERE id = ?").bind(a.session.accountId).run();
    await expect(db().prepare("UPDATE accounts SET github_user_id = 555 WHERE id = ?").bind(b.session.accountId).run()).rejects.toThrow(/UNIQUE/);
  });

  it("removes the tables and columns of the older ways to sign in", async () => {
    const names = (await db().prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all<{ name: string }>()).results.map((r) => r.name);
    for (const gone of ["login_links", "webauthn_credentials", "webauthn_challenges", "account_merges", "account_merge_spaces"]) expect(names).not.toContain(gone);
    const columns = (await db().prepare("PRAGMA table_info(accounts)").all<{ name: string }>()).results.map((c) => c.name);
    expect(columns).not.toContain("recovery_hash");
    expect(columns).not.toContain("merging_at");
  });
});

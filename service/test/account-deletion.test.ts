import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { SyncSpace } from "../src/sync-space";
import { account, call, change, db, newProject, pairDevice, pull, push, sha256, signIn } from "./helpers";

const count = async (sql: string, ...args: unknown[]) =>
  (await db().prepare(sql).bind(...args).first<{ n: number }>())!.n;

async function userTables(projectId: string): Promise<string[]> {
  const stub = env.SYNC_SPACE.get(env.SYNC_SPACE.idFromName(projectId));
  return runInDurableObject(stub, (_i, state) =>
    state.storage.sql
      .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%'")
      .toArray()
      .map((r) => r.name),
  );
}

async function recordCount(projectId: string): Promise<number> {
  const stub = env.SYNC_SPACE.get(env.SYNC_SPACE.idFromName(projectId));
  return runInDurableObject(stub, (_i, state) => state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM records").one().n);
}

describe("POST /v1/dash/account/delete", () => {
  it("requires the exact confirmation and deletes nothing without it", async () => {
    const { session, device } = await account();
    for (const confirm of [undefined, "delete", "DELETE ", true, ""]) {
      const res = await call("/v1/dash/account/delete", { json: { confirm }, cookie: session.cookie });
      expect(res.status, String(confirm)).toBe(400);
    }
    expect((await call("/v1/me", { bearer: device.token })).status).toBe(200);
    expect(await count("SELECT COUNT(*) AS n FROM accounts WHERE id = ?", session.accountId)).toBe(1);
  });

  it("requires a session", async () => {
    expect((await call("/v1/dash/account/delete", { json: { confirm: "DELETE" } })).status).toBe(401);
  });

  it("wipes D1 rows, every owned space and the cookie, and kills all device tokens", async () => {
    const { session, device } = await account();
    const second = await pairDevice(session, "second");
    const repo = await newProject(device.token, "repo", "github.com/acme/gone");
    const personal = await newProject(device.token, "personal");
    await push(device.token, repo, [await change({ key: "a", body: "secret one" })]);
    await push(second.token, personal, [await change({ key: "b", body: "secret two" })]);
    expect((await pull(device.token, repo)).body.changes).toHaveLength(1);
    expect(await userTables(repo)).toContain("records");

    const del = await call("/v1/dash/account/delete", { json: { confirm: "DELETE" }, cookie: session.cookie });
    expect(del.status).toBe(200);
    expect(del.body).toEqual({ ok: true });
    expect(del.headers.get("Set-Cookie")).toMatch(/^__Host-mtl_ses=;.*Max-Age=0/);

    const id = session.accountId;
    expect(await count("SELECT COUNT(*) AS n FROM accounts WHERE id = ?", id)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM account_emails WHERE account_id = ?", id)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM sessions WHERE account_id = ?", id)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM devices WHERE account_id = ?", id)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM device_codes WHERE account_id = ?", id)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM projects WHERE owner_id = ?", id)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM project_origins WHERE project_id IN (?, ?)", repo, personal)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM entitlements WHERE owner_id = ?", id)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM login_links WHERE email_norm = ?", session.email)).toBe(0);

    // Durable Object storage holds only the empty retired schema: no record bodies survive.
    expect(await userTables(repo)).toEqual(["meta", "records"]);
    expect(await recordCount(repo)).toBe(0);
    expect(await recordCount(personal)).toBe(0);

    for (const token of [device.token, second.token]) {
      expect((await call("/v1/me", { bearer: token })).status).toBe(401);
      expect((await call(`/v1/spaces/${repo}/changes`, { bearer: token })).status).toBe(401);
    }
    expect((await call("/v1/dash/me", { cookie: session.cookie })).status).toBe(401);
  });

  it("leaves other accounts and their spaces untouched", async () => {
    const gone = await account();
    const stays = await account();
    const goneProject = await newProject(gone.device.token);
    const keepProject = await newProject(stays.device.token);
    await push(gone.device.token, goneProject, [await change({ key: "a", body: "x" })]);
    await push(stays.device.token, keepProject, [await change({ key: "a", body: "y" })]);
    await call("/v1/dash/account/delete", { json: { confirm: "DELETE" }, cookie: gone.session.cookie });
    const kept = await pull(stays.device.token, keepProject);
    expect(kept.status).toBe(200);
    expect(kept.body.changes[0].body).toBe("y");
    expect((await call("/v1/dash/me", { cookie: stays.session.cookie })).status).toBe(200);
  });

  it("lets the same address sign up again as a brand-new account with empty spaces", async () => {
    const first = await account();
    const project = await newProject(first.device.token, "personal");
    await push(first.device.token, project, [await change({ key: "a", body: "old" })]);
    await call("/v1/dash/account/delete", { json: { confirm: "DELETE" }, cookie: first.session.cookie });
    const again = await signIn(first.session.email);
    expect(again.created).toBe(true);
    expect(again.accountId).not.toBe(first.session.accountId);
    const paired = await pairDevice(again);
    const fresh = await newProject(paired.token, "personal");
    expect(fresh).not.toBe(project);
    expect((await pull(paired.token, fresh)).body.changes).toEqual([]);
  });

  it("retires each space, so a push that was already authorized cannot recreate data", async () => {
    const { session, device } = await account();
    const project = await newProject(device.token);
    await push(device.token, project, [await change({ key: "a", body: "x" })]);
    await call("/v1/dash/account/delete", { json: { confirm: "DELETE" }, cookie: session.cookie });
    const stub = env.SYNC_SPACE.get(env.SYNC_SPACE.idFromName(project));
    const body = "after";
    const late = { key: "k", kind: "hop", visibility: "team", base: null, hash: await sha256(body), body };
    const attempt = (fn: (i: SyncSpace) => Promise<unknown>) =>
      runInDurableObject(stub, async (inst: SyncSpace) => {
        try {
          await fn(inst);
          return "accepted";
        } catch (error) {
          return String(error);
        }
      });
    const who = { accountId: session.accountId, deviceId: device.deviceId };
    expect(await attempt((i) => i.push(who, [late]))).toContain("space_retired");
    expect(await attempt(async (i) => i.changes(who, 0, 10))).toContain("space_retired");
    expect(await recordCount(project)).toBe(0);
  });

  it("refuses with 409 while the account still owns a team, deleting nothing", async () => {
    const { session, device } = await account();
    await db().prepare("INSERT INTO teams (id, name, slug, created_by, created_at) VALUES (?, 'T', ?, ?, 1)").bind(`team_${session.accountId}`, `slug-${session.accountId}`, session.accountId).run();
    const res = await call("/v1/dash/account/delete", { json: { confirm: "DELETE" }, cookie: session.cookie });
    expect(res.status).toBe(409);
    expect((await call("/v1/me", { bearer: device.token })).status).toBe(200);
  });

  it("requires the service Origin", async () => {
    const { session } = await account();
    const res = await call("/v1/dash/account/delete", { json: { confirm: "DELETE" }, cookie: session.cookie, origin: "https://evil.example" });
    expect(res.status).toBe(403);
    expect(await count("SELECT COUNT(*) AS n FROM accounts WHERE id = ?", session.accountId)).toBe(1);
  });
});

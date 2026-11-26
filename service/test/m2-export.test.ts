import { describe, expect, it } from "vitest";
import { account, call, change, db, newProject, pairDevice, push, signIn, unique } from "./helpers";

const MIB = 1024 * 1024;

interface ExportFile {
  account: { id: string; display_name: string | null; emails: { email: string }[] };
  exported_at: number;
  projects: { project: { id: string; name: string; kind: string; owner_type: string; origins: string[] }; records: any[] }[];
}

async function exportOf(cookie: string) {
  const res = await call<ExportFile>("/v1/dash/export", { cookie });
  return res;
}

/** A team project with two members, both holding the Pro grant through the team. */
async function sharedTeamProject(a: string, b: string): Promise<string> {
  const teamId = `team_${unique()}`;
  const projectId = `prj_${unique()}`;
  await db().batch([
    db().prepare("INSERT INTO teams (id, name, slug, created_by, created_at) VALUES (?, 'T', ?, ?, 1)").bind(teamId, teamId, a),
    db().prepare("INSERT INTO team_members (team_id, account_id, role, status, joined_at) VALUES (?, ?, 'owner', 'active', 1), (?, ?, 'member', 'active', 1)").bind(teamId, a, teamId, b),
    db().prepare("INSERT INTO projects (id, owner_type, owner_id, name, kind, created_at) VALUES (?, 'team', ?, 'shared', 'repo', 1)").bind(projectId, teamId),
    db().prepare("INSERT INTO project_members (project_id, account_id, role, status) VALUES (?, ?, 'maintainer', 'active'), (?, ?, 'member', 'active')").bind(projectId, a, projectId, b),
    db().prepare("INSERT INTO entitlements (owner_type, owner_id, feature, source, starts_at) VALUES ('team', ?, 'pro', 'grant', 1)").bind(teamId),
  ]);
  return projectId;
}

describe("GET /v1/dash/export", () => {
  it("needs a session", async () => {
    expect((await call("/v1/dash/export")).status).toBe(401);
    expect((await call("/v1/dash/export", { bearer: "mtl_dev_" + "a".repeat(32) })).status).toBe(401);
  });

  it("exports an empty account as valid JSON with an attachment header", async () => {
    const { session } = await account();
    const res = await exportOf(session.cookie);
    expect(res.status).toBe(200);
    expect(res.body.account).toMatchObject({ id: session.accountId, emails: [{ email: session.email }] });
    expect(res.body.projects).toEqual([]);
    expect(typeof res.body.exported_at).toBe("number");
  });

  it("sets Content-Disposition, JSON type and no-store", async () => {
    const { session } = await account();
    const res = await exportOf(session.cookie);
    expect(res.headers.get("Content-Disposition")).toMatch(/^attachment; filename="mental-export-\d{4}-\d{2}-\d{2}\.json"$/);
    expect(res.headers.get("Content-Type")).toMatch(/^application\/json/);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  it("includes every owned project with live records and tombstones, origins and kinds", async () => {
    const { session, device } = await account();
    const repo = await newProject(device.token, "repo", "github.com/acme/exp");
    const personal = await newProject(device.token, "personal");
    const empty = await newProject(device.token);
    const keep = await change({ key: "notes/keep.md", kind: "note", visibility: "private", body: 'unicode "quotes" \\ é 日本語 \n newline' });
    const gone = await change({ key: "attention/gone.md", kind: "attention", body: "will be deleted" });
    await push(device.token, repo, [keep, gone]);
    await push(device.token, repo, [await change({ key: "attention/gone.md", kind: "attention", base: gone.hash as string, deleted: true })]);
    await push(device.token, personal, [await change({ key: "hop", body: "personal hop" })]);

    const res = await exportOf(session.cookie);
    expect(res.status).toBe(200);
    expect(res.body.projects.map((p) => p.project.id).sort()).toEqual([repo, personal, empty].sort());
    const byId = Object.fromEntries(res.body.projects.map((p) => [p.project.id, p]));
    expect(byId[repo].project).toMatchObject({ kind: "repo", owner_type: "account", origins: ["github.com/acme/exp"] });
    expect(byId[empty].records).toEqual([]);
    const records = Object.fromEntries(byId[repo].records.map((r: any) => [r.key, r]));
    expect(records["notes/keep.md"]).toMatchObject({ kind: "note", visibility: "private", body: 'unicode "quotes" \\ é 日本語 \n newline', deleted: false, hash: keep.hash, author_id: session.accountId });
    expect(records["attention/gone.md"]).toMatchObject({ deleted: true, hash: "-", body: null });
    expect(byId[personal].records.map((r: any) => r.body)).toEqual(["personal hop"]);
  });

  it("never includes another account's projects or records", async () => {
    const a = await account();
    const b = await account();
    const pa = await newProject(a.device.token);
    const pb = await newProject(b.device.token);
    await push(a.device.token, pa, [await change({ key: "a", body: "alice only" })]);
    await push(b.device.token, pb, [await change({ key: "b", body: "bob only" })]);
    const text = JSON.stringify((await exportOf(a.session.cookie)).body);
    expect(text).toContain("alice only");
    expect(text).not.toContain("bob only");
    expect(text).not.toContain(pb);
  });

  it("in a team project exports only the caller's own records, never another author's private or team ones", async () => {
    const a = await account();
    const b = await account();
    const project = await sharedTeamProject(a.session.accountId, b.session.accountId);
    await push(a.device.token, project, [
      await change({ key: "a-team", kind: "decision", visibility: "team", body: "alice team" }),
      await change({ key: "a-private", kind: "note", visibility: "private", body: "alice private" }),
    ]);
    await push(b.device.token, project, [
      await change({ key: "b-team", kind: "decision", visibility: "team", body: "bob team" }),
      await change({ key: "b-private", kind: "note", visibility: "private", body: "bob private secret" }),
    ]);

    const mine = await exportOf(a.session.cookie);
    const p = mine.body.projects.find((x) => x.project.id === project)!;
    expect(p.project.owner_type).toBe("team");
    expect(p.records.map((r) => r.key).sort()).toEqual(["a-private", "a-team"]);
    expect(JSON.stringify(mine.body)).not.toContain("bob");

    const theirs = await exportOf(b.session.cookie);
    const q = theirs.body.projects.find((x) => x.project.id === project)!;
    expect(q.records.map((r) => r.key).sort()).toEqual(["b-private", "b-team"]);
    expect(JSON.stringify(theirs.body)).not.toContain("alice");
  });

  it("omits a project that a delete has locked, and a project that was deleted", async () => {
    const { session, device } = await account();
    const locked = await newProject(device.token);
    const gone = await newProject(device.token);
    const live = await newProject(device.token);
    await db().prepare("UPDATE projects SET deleted_at = 1 WHERE id = ?").bind(locked).run();
    const name = (await db().prepare("SELECT name FROM projects WHERE id = ?").bind(gone).first<{ name: string }>())!.name;
    await call(`/v1/dash/projects/${gone}/delete`, { json: { confirm: name }, cookie: session.cookie });
    expect((await exportOf(session.cookie)).body.projects.map((p) => p.project.id)).toEqual([live]);
  });

  it("works for an account whose Pro grant ended: your data stays yours", async () => {
    const { session, device } = await account();
    const id = await newProject(device.token);
    await push(device.token, id, [await change({ key: "k", body: "still mine" })]);
    await db().prepare("UPDATE entitlements SET ends_at = 1 WHERE owner_type = 'account' AND owner_id = ?").bind(session.accountId).run();
    expect((await push(device.token, id, [await change({ key: "k2", body: "x" })])).status).toBe(402);
    const res = await exportOf(session.cookie);
    expect(res.status).toBe(200);
    expect(res.body.projects[0].records[0].body).toBe("still mine");
  });

  it("streams a space larger than the 32 MiB RPC limit without buffering it whole", async () => {
    const { session, device } = await account();
    const project = await newProject(device.token);
    const total = 34;
    for (let i = 0; i < total; i += 3) {
      const batch = [];
      for (let j = i; j < Math.min(i + 3, total); j++) batch.push(await change({ key: `big-${j}`, body: `b${j}-`.padEnd(MIB, "x") }));
      expect((await push(device.token, project, batch)).status).toBe(200);
    }
    // A second small project after the big one proves the stream carries on across projects.
    const small = await newProject(device.token);
    await push(device.token, small, [await change({ key: "tail", body: "tail" })]);

    const { exports } = await import("cloudflare:workers");
    const res = await exports.default.fetch(
      new Request("https://app.getmental.dev/v1/dash/export", { headers: { Cookie: session.cookie, "CF-Connecting-IP": "203.0.113.9" } }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Length")).toBeNull();
    const reader = res.body!.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    let biggest = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      bytes += value.byteLength;
      biggest = Math.max(biggest, value.byteLength);
    }
    expect(bytes).toBeGreaterThan(total * MIB);
    expect(chunks.length).toBeGreaterThan(8);
    // No chunk anywhere near the whole file: pages are ~4 MiB of body each.
    expect(biggest).toBeLessThan(6 * MIB);
    const parsed = JSON.parse(new TextDecoder().decode(await new Blob(chunks).arrayBuffer())) as ExportFile;
    const bigP = parsed.projects.find((p) => p.project.id === project)!;
    expect(bigP.records).toHaveLength(total);
    expect(new Set(bigP.records.map((r) => r.key)).size).toBe(total);
    expect(bigP.records.every((r) => r.body.length === MIB)).toBe(true);
    expect(parsed.projects.find((p) => p.project.id === small)!.records[0].body).toBe("tail");
  }, 180_000);

  it("a second account paired later still cannot read the first account's export", async () => {
    const a = await account();
    const b = await signIn();
    await pairDevice(b);
    const pa = await newProject(a.device.token);
    await push(a.device.token, pa, [await change({ key: "a", body: "alice only" })]);
    expect(JSON.stringify((await exportOf(b.cookie)).body)).not.toContain("alice only");
  });
});

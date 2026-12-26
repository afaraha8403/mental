import { describe, expect, it } from "vitest";
import { account, call, db, newProject, unique } from "./helpers";

describe("projects API", () => {
  it("creates repo and personal projects and returns the contract shape", async () => {
    const { session, device } = await account();
    const repo = await call("/v1/projects", { json: { name: "app", kind: "repo", origin: "github.com/acme/app" }, bearer: device.token });
    expect(repo.status).toBe(200);
    expect(repo.body.project).toEqual({ id: expect.stringMatching(/^prj_[A-Za-z0-9]{20}$/), name: "app", kind: "repo" });
    const personal = await call("/v1/projects", { json: { name: "me", kind: "personal" }, bearer: device.token });
    expect(personal.status).toBe(200);
    expect(personal.body.project.kind).toBe("personal");

    const owner = await db().prepare("SELECT owner_type, owner_id FROM projects WHERE id = ?").bind(repo.body.project.id).first<any>();
    expect(owner).toEqual({ owner_type: "account", owner_id: session.accountId });
    const origin = await db().prepare("SELECT origin_norm FROM project_origins WHERE project_id = ?").bind(repo.body.project.id).all<any>();
    expect(origin.results).toEqual([{ origin_norm: "github.com/acme/app" }]);
  });

  it("allows only one personal project per account, but several repo projects", async () => {
    const { device } = await account();
    expect((await call("/v1/projects", { json: { name: "a", kind: "personal" }, bearer: device.token })).status).toBe(200);
    const second = await call("/v1/projects", { json: { name: "b", kind: "personal" }, bearer: device.token });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe("conflict");
    expect((await call("/v1/projects", { json: { name: "c", kind: "repo" }, bearer: device.token })).status).toBe(200);
    expect((await call("/v1/projects", { json: { name: "d", kind: "repo" }, bearer: device.token })).status).toBe(200);
    // Another account may have its own personal project.
    const other = await account();
    expect((await call("/v1/projects", { json: { name: "a", kind: "personal" }, bearer: other.device.token })).status).toBe(200);
  });

  it("lets only one of two parallel personal creates win", async () => {
    const { device } = await account();
    const rs = await Promise.all([1, 2, 3].map((i) => call("/v1/projects", { json: { name: `p${i}`, kind: "personal" }, bearer: device.token })));
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409, 409]);
  });

  it("validates name, kind and origin", async () => {
    const { device } = await account();
    const bad = (json: unknown) => call("/v1/projects", { json, bearer: device.token });
    expect((await bad({ kind: "repo" })).status).toBe(400);
    expect((await bad({ name: "", kind: "repo" })).status).toBe(400);
    expect((await bad({ name: "x".repeat(101), kind: "repo" })).status).toBe(400);
    expect((await bad({ name: "x", kind: "team" })).status).toBe(400);
    expect((await bad({ name: "x" })).status).toBe(400);
    expect((await bad({ name: "x", kind: "repo", origin: "" })).status).toBe(400);
    expect((await bad({ name: "x", kind: "repo", origin: 3 })).status).toBe(400);
  });

  it("filters by origin and lists everything without a filter", async () => {
    const { device } = await account();
    const a = await newProject(device.token, "repo", "github.com/acme/a");
    const b = await newProject(device.token, "repo", "github.com/acme/b");
    const none = await newProject(device.token, "repo");
    const filtered = await call("/v1/projects?origin=github.com/acme/a", { bearer: device.token });
    expect(filtered.body.projects.map((p: any) => p.id)).toEqual([a]);
    expect(filtered.body.projects[0]).toEqual({ id: a, name: expect.any(String), kind: "repo" });
    expect((await call("/v1/projects?origin=github.com/acme/zzz", { bearer: device.token })).body.projects).toEqual([]);
    const all = await call("/v1/projects", { bearer: device.token });
    expect(all.body.projects.map((p: any) => p.id).sort()).toEqual([a, b, none].sort());
  });

  it("returns every project that shares an origin", async () => {
    const { device } = await account();
    const origin = `github.com/acme/dup-${unique()}`;
    const one = await newProject(device.token, "repo", origin);
    const two = await newProject(device.token, "repo", origin);
    const res = await call(`/v1/projects?origin=${origin}`, { bearer: device.token });
    expect(res.body.projects.map((p: any) => p.id).sort()).toEqual([one, two].sort());
  });

  it("gives two computers that link one repository at the same time the same project", async () => {
    const { device } = await account();
    const origin = `github.com/acme/race-${unique()}`;
    const create = (extra: object = {}) => call("/v1/projects", { json: { name: "app", kind: "repo", origin, reuse: true, ...extra }, bearer: device.token });
    const rs = await Promise.all([create(), create(), create()]);
    expect(rs.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(new Set(rs.map((r) => r.body.project.id)).size).toBe(1);
    expect(rs.filter((r) => r.body.existing)).toHaveLength(2);
    // GitHub does not tell upper and lower case apart. Another host may.
    expect((await create({ origin: origin.replace("acme", "Acme") })).body).toMatchObject({ existing: true, project: { id: rs[0].body.project.id } });
    expect((await call(`/v1/projects?origin=${origin.replace("acme", "ACME")}`, { bearer: device.token })).body.projects).toHaveLength(1);
    const git = await create({ origin: "git.example.com/acme/app" });
    expect((await create({ origin: "git.example.com/Acme/app" })).body.project.id).not.toBe(git.body.project.id);
    // Another account gets its own, and a person can still ask for a second one.
    const other = await account();
    const theirs = await call("/v1/projects", { json: { name: "app", kind: "repo", origin, reuse: true }, bearer: other.device.token });
    expect(theirs.body.project.id).not.toBe(rs[0].body.project.id);
    expect((await create({ reuse: false })).body.project.id).not.toBe(rs[0].body.project.id);
  });

  it("answers a preview CLI from before team sync that asks for one project", async () => {
    const { session, device } = await account();
    const id = await newProject(device.token, "repo", "github.com/acme/old-cli");
    const res = await call(`/v1/projects/${id}`, { bearer: device.token });
    expect(res.body).toMatchObject({ project: { id, name: expect.any(String), kind: "repo", owner_type: "account", join_policy: "admin", origins: ["github.com/acme/old-cli"] }, members: [] });
    const other = await account();
    expect((await call(`/v1/projects/${id}`, { bearer: other.device.token })).status).toBe(403);
    expect(session.accountId).not.toBe(other.session.accountId);
  });

  it("isolates accounts: B never sees A's projects, with or without the origin filter", async () => {
    const a = await account();
    const b = await account();
    const origin = `github.com/acme/secret-${unique()}`;
    const pa = await newProject(a.device.token, "repo", origin);
    const pb = await newProject(b.device.token, "repo");
    expect((await call(`/v1/projects?origin=${origin}`, { bearer: b.device.token })).body.projects).toEqual([]);
    expect((await call("/v1/projects", { bearer: b.device.token })).body.projects.map((p: any) => p.id)).toEqual([pb]);
    expect((await call("/v1/projects", { bearer: a.device.token })).body.projects.map((p: any) => p.id)).toEqual([pa]);
  });

  it("requires a device token", async () => {
    expect((await call("/v1/projects")).status).toBe(401);
    expect((await call("/v1/projects", { json: { name: "x", kind: "repo" } })).status).toBe(401);
  });
});

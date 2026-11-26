import { describe, expect, it } from "vitest";
import { account, call, db, newProject, unique } from "./helpers";

describe("projects API", () => {
  it("creates repo and personal projects and returns the contract shape", async () => {
    const { session, device } = await account();
    const repo = await call("/v1/projects", { json: { name: "app", kind: "repo", origin: "github.com/acme/app" }, bearer: device.token });
    expect(repo.status).toBe(200);
    expect(repo.body.project).toEqual({ id: expect.stringMatching(/^prj_[A-Za-z0-9]{20}$/), name: "app", kind: "repo", owner_type: "account" });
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
    expect(filtered.body.projects[0]).toEqual({ id: a, name: expect.any(String), kind: "repo", owner_type: "account" });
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

  it("lists projects with origins on the dashboard", async () => {
    const { session, device } = await account();
    const id = await newProject(device.token, "repo", "github.com/acme/dash");
    const empty = await newProject(device.token, "personal");
    const res = await call("/v1/dash/projects", { cookie: session.cookie });
    expect(res.status).toBe(200);
    const byId = Object.fromEntries(res.body.projects.map((p: any) => [p.id, p]));
    expect(byId[id]).toMatchObject({ kind: "repo", owner_type: "account", origins: ["github.com/acme/dash"], created_at: expect.any(Number) });
    expect(byId[empty].origins).toEqual([]);
    const other = await account();
    expect((await call("/v1/dash/projects", { cookie: other.session.cookie })).body.projects).toEqual([]);
    expect((await call("/v1/dash/projects")).status).toBe(401);
  });
});

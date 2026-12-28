import { afterEach, describe, expect, it, vi } from "vitest";
import { account, call, envWith, freshIp, newProject, signIn } from "./helpers";

type Line = Record<string, unknown>;
const spies = () => (["log", "warn", "error"] as const).map((level) => ({ level, spy: vi.spyOn(console, level).mockImplementation(() => {}) }));
let watched: ReturnType<typeof spies> = [];
const watch = () => (watched = spies());
const lines = (): (Line & { level: string })[] =>
  watched.flatMap(({ level, spy }) => spy.mock.calls.map(([line]) => line as Line).filter((line) => line?.event === "request").map((line) => ({ ...line, level })));

afterEach(() => vi.restoreAllMocks());

describe("request log", () => {
  it("writes one line for a sync, with who, what and how much, and answers its id", async () => {
    const { session, device } = await account();
    const project = await newProject(device.token);
    watch();
    const res = await call(`/v1/spaces/${project}/push`, { bearer: device.token, json: { changes: [{ nonsense: "my private words" }] }, headers: { "User-Agent": "mental-cli/1.2.3" } });
    expect(res.status).toBe(200);
    expect(lines()).toHaveLength(1);
    expect(lines()[0]).toMatchObject({
      level: "log", method: "POST", route: "/v1/spaces/:projectId/push", projectId: project, status: 200, client: "mental-cli/1.2.3",
      account: session.accountId, device: device.deviceId, sent: 1, applied: 0, rejected: 1, conflicts: 0,
    });
    expect(lines()[0]!.request_id).toMatch(/^req_[a-z0-9]{16}$/);
    expect(res.headers.get("X-Request-Id")).toBe(lines()[0]!.request_id);
  });

  it("never holds an address, a token, a query or the words of a record", async () => {
    const { session, device } = await account();
    const project = await newProject(device.token);
    const ip = freshIp();
    watch();
    await call(`/v1/spaces/${project}/push`, { bearer: device.token, ip, json: { changes: [{ key: "secret-title", body: "my private words" }] } });
    await call(`/v1/spaces/${project}/changes?since=0&team_since=`, { bearer: device.token, ip });
    await call("/v1/projects?origin=github.com/private/name", { bearer: device.token, ip });
    await call("/auth/github/callback?code=oauth-code&state=oauth-state", { ip, headers: { "User-Agent": "someone@example.com" } });
    await call("/v1/me", { bearer: "mtl_dvc_wrong", ip });
    expect(lines()).toHaveLength(5);
    const text = JSON.stringify(watched.map(({ spy }) => spy.mock.calls));
    for (const secret of [ip, device.token, "mtl_dvc_wrong", "secret-title", "private", "oauth", "example.com", session.cookie]) expect(text, secret).not.toContain(secret);
  });

  it("names the code and the reason of a refusal as a warning", async () => {
    const { device } = await account();
    const project = await newProject(device.token);
    watch();
    const res = await call(`/v1/spaces/${project}/changes?since=-4`, { bearer: device.token });
    expect(res.status).toBe(400);
    expect(lines()).toMatchObject([{ level: "warn", status: 400, code: "bad_request", message: "since must be an integer >= 0", device: device.deviceId }]);
  });

  it("keeps the stack of a failure of the server out of the answer and in the line", async () => {
    const session = await signIn();
    watch();
    const broken = envWith({ DB: { prepare: () => { throw new Error("database is away"); } } });
    const res = await call("/v1/dash/me", { cookie: session.cookie, env: broken });
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ ok: false, error: { code: "internal_error", message: "Internal error" } });
    expect(lines()).toMatchObject([{ level: "error", status: 500, code: "internal_error", request_id: res.headers.get("X-Request-Id") }]);
    expect(lines()[0]!.error).toMatch(/database is away[\s\S]*\n\s+at /);
  });

  it("logs an unknown API path, and nothing for pages and scanners", async () => {
    watch();
    await call("/v1/nope");
    await call("/wp-login.php", { json: {} });
    await call("/settings");
    expect(lines()).toMatchObject([{ route: "unknown", path: "/v1/nope", status: 404, code: "not_found" }]);
  });
});

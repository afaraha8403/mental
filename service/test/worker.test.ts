import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const get = (path: string, headers?: Record<string, string>) =>
  exports.default.fetch(new Request(`https://app.getmental.dev${path}`, { headers }));

describe("worker routing", () => {
  it("answers GET /v1/health with the service identity", async () => {
    const res = await get("/v1/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, service: "mental-pro", protocol: 1 });
  });

  it("accepts protocol 1 and rejects unsupported versions with 426", async () => {
    const ok = await get("/v1/health", { "X-Mental-Protocol": "1" });
    expect(ok.status).toBe(200);

    for (const value of ["2", "0", "abc"]) {
      const res = await get("/v1/health", { "X-Mental-Protocol": value });
      expect(res.status).toBe(426);
      const body = (await res.json()) as { ok: boolean; error: { code: string; message: string } };
      expect(body.ok).toBe(false);
      expect(body.error.code).toBe("upgrade_required");
      expect(body.error.message).toBeTruthy();
    }
  });

  it("returns a JSON 404 for unknown /v1 paths", async () => {
    const res = await get("/v1/nope");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      ok: false,
      error: { code: "not_found", message: "not_found" },
    });
  });

  it("falls through to static assets outside /v1", async () => {
    const res = await get("/");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Mental Pro");
  });
});

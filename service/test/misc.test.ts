import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { sendMail } from "../src/mail";
import { call, envWith, signIn, unique } from "./helpers";

describe("dev outbox", () => {
  it("is available in development mode and returns the newest messages first", async () => {
    const to = `outbox-${unique()}@example.com`;
    for (const n of ["first", "second"]) await sendMail(env as Env, { to, subject: "Hello", text: n });
    const res = await call(`/v1/dev/outbox?to=${encodeURIComponent(to)}`);
    expect(res.status).toBe(200);
    expect(res.body.messages).toHaveLength(2);
    expect(res.body.messages[0]).toMatchObject({ to, subject: "Hello", text: "second" });
    expect(res.body.messages[0].created_at).toBeGreaterThanOrEqual(res.body.messages[1].created_at);
  });

  it("requires ?to= and finds nothing for other addresses", async () => {
    expect((await call("/v1/dev/outbox")).status).toBe(400);
    expect((await call(`/v1/dev/outbox?to=nobody-${unique()}@example.com`)).body.messages).toEqual([]);
  });

  it("is a 404 when DEV_MODE is unset, and mail goes through env.EMAIL and not to D1", async () => {
    const to = `prod-${unique()}@example.com`;
    const sent: any[] = [];
    const prod = envWith({ DEV_MODE: undefined, EMAIL: { send: async (m: unknown) => (sent.push(m), { messageId: "x" }) } });
    const res = await call(`/v1/dev/outbox?to=${to}`, { env: prod });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("not_found");
    await sendMail(prod, { to, subject: "Hello", text: "Body", html: "<p>Body</p>" });
    expect(sent).toEqual([{ from: { email: "no-reply@getmental.dev", name: "Mental" }, to, subject: "Hello", text: "Body", html: "<p>Body</p>" }]);
    // Dev mode is back on for this read: the earlier mail must not have reached the outbox.
    expect((await call(`/v1/dev/outbox?to=${to}`)).body.messages).toEqual([]);
  });

  it("is a 404 for any DEV_MODE value other than 1", async () => {
    for (const value of ["0", "true", ""]) {
      const res = await call("/v1/dev/outbox?to=a@b.co", { env: envWith({ DEV_MODE: value }) });
      expect(res.status, value).toBe(404);
    }
  });
});

describe("routing", () => {
  it("serves the SPA for browser pages that are not API routes", async () => {
    for (const path of ["/auth/github/done?error=denied", "/auth/anything", "/device", "/join/mtl_inv_abc"]) {
      const res = await call(path);
      expect(res.status, path).toBe(200);
      expect(String(res.body), path).toContain("<html");
      expect(res.headers.get("Referrer-Policy"), path).toBe("no-referrer");
    }
  });

  it("serves the SPA on a refresh of a client-side route such as /projects", async () => {
    for (const path of ["/projects", "/account", "/devices"]) {
      const res = await call(path);
      expect(res.status, path).toBe(200);
      expect(String(res.body), path).toContain("<html");
    }
  });

  it("does not serve the SPA for non-GET methods on unknown browser paths", async () => {
    const res = await call("/device", { method: "POST", json: {} });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("not_found");
    expect((await call("/auth/nope", { method: "POST", json: {} })).status).toBe(404);
  });

  it("returns JSON 404 for unknown API paths and wrong methods", async () => {
    expect((await call("/v1/nope")).status).toBe(404);
    expect((await call("/v1/dash/nope")).status).toBe(404);
    expect((await call("/v1/health", { method: "POST", json: {} })).status).toBe(404);
    expect((await call("/v1/me", { method: "POST", json: {} })).status).toBe(404);
  });

  it("answers health with the service identity, with or without the protocol header", async () => {
    const res = await call("/v1/health");
    expect(res.body).toEqual({ ok: true, service: "mental-pro", protocol: 1 });
    expect((await call("/v1/health", { protocol: "1" })).status).toBe(200);
    expect((await call("/v1/health", { protocol: "7" })).status).toBe(426);
  });

  it("marks API responses uncacheable", async () => {
    const s = await signIn();
    const res = await call("/v1/dash/me", { cookie: s.cookie });
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("turns an unexpected failure into a generic 500 envelope", async () => {
    const broken = envWith({ DB: { prepare: () => { throw new Error("boom"); } } });
    const res = await call("/v1/me", { bearer: "mtl_dev_" + "a".repeat(32), env: broken });
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ ok: false, error: { code: "internal_error", message: "Internal error" } });
  });
});

describe("mail failure logging", () => {
  it("logs only the error class, never a provider message that echoes the recipient", async () => {
    const s = await signIn();
    const to = s.email;
    const failing = envWith({
      DEV_MODE: undefined,
      EMAIL: {
        send: async () => {
          throw new Error(`delivery to ${to} refused`);
        },
      },
    });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const code = await call("/v1/device/code", { json: { name: "laptop", platform: "linux" } });
      const res = await call("/v1/dash/device/approve", { json: { user_code: code.body.user_code }, cookie: s.cookie, env: failing });
      expect(res.status).toBe(200);
      const logged = spy.mock.calls.map((args) => args.map(String).join(" ")).join("\n");
      expect(logged).toContain("account mail failed");
      expect(logged).not.toContain(to);
    } finally {
      spy.mockRestore();
    }
  });
});

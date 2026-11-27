import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { runCleanup } from "../src/cleanup";
import { call, db, envWith, freshIp, signIn, unique, type Session } from "./helpers";
import { SoftAuthenticator } from "./passkey-authenticator";

const COUNTER_NOTICE = "passkey.counter_regression";

/** Registers `auth` on the session's account through the real routes. */
async function register(session: Session, auth: SoftAuthenticator, name = "laptop") {
  const options = await call("/v1/dash/passkeys/register/options", { json: {}, cookie: session.cookie });
  expect(options.status).toBe(200);
  const res = await call("/v1/dash/passkeys/register/verify", {
    json: { name, response: auth.register(options.body.options) },
    cookie: session.cookie,
  });
  return { options: options.body.options, res };
}

/** Starts a usernameless sign-in and returns the challenge to sign. */
async function signInOptions(ip = freshIp()) {
  const res = await call("/auth/passkey/options", { json: {}, ip });
  expect(res.status).toBe(200);
  return { challengeId: res.body.challengeId as string, options: res.body.options, ip };
}

async function signInWith(auth: SoftAuthenticator, over: { origin?: string; counter?: number } = {}, e?: Env) {
  const { challengeId, options } = await signInOptions();
  return call("/auth/passkey/verify", { json: { challengeId, response: auth.assert(options, over) }, env: e });
}

async function notices(session: Session): Promise<{ kind: string; detail: Record<string, unknown> }[]> {
  return (await call("/v1/dash/me", { cookie: session.cookie })).body.notices;
}

const kinds = async (session: Session) => (await notices(session)).map((n) => n.kind);

const cookieOf = (setCookie: string | null) => /^(__Host-mtl_ses=[^;]+)/.exec(setCookie ?? "")?.[1];

describe("passkey registration and management", () => {
  it("registers, lists, renames and signs in with a passkey", async () => {
    const session = await signIn();
    const auth = new SoftAuthenticator();
    const { res } = await register(session, auth, "MacBook");
    expect(res.status).toBe(200);
    expect(res.body.passkey).toMatchObject({ id: auth.id, name: "MacBook", last_used_at: null });
    expect(await kinds(session)).toContain("passkey.added");
    expect((await notices(session)).find((n) => n.kind === "passkey.added")!.detail).toEqual({ name: "MacBook" });

    const list = await call("/v1/dash/passkeys", { cookie: session.cookie });
    expect(list.status).toBe(200);
    expect(list.body.passkeys).toHaveLength(1);
    expect(list.body.passkeys[0]).toMatchObject({ id: auth.id, name: "MacBook", last_used_at: null, transports: ["internal"] });
    expect(JSON.stringify(list.body)).not.toContain("public_key");

    const renamed = await call(`/v1/dash/passkeys/${auth.id}/rename`, { json: { name: "Work MacBook" }, cookie: session.cookie });
    expect(renamed.status).toBe(200);
    expect((await call("/v1/dash/passkeys", { cookie: session.cookie })).body.passkeys[0].name).toBe("Work MacBook");

    // Sign in from a browser that has no cookie at all.
    const signedIn = await signInWith(auth);
    expect(signedIn.status).toBe(200);
    expect(signedIn.body.account.id).toBe(session.accountId);
    const setCookie = signedIn.headers.get("Set-Cookie")!;
    expect(setCookie).toMatch(/^__Host-mtl_ses=mtl_ses_[A-Za-z0-9]{32}; Secure; HttpOnly; SameSite=Lax; Path=\/; Max-Age=/);
    const me = await call("/v1/dash/me", { cookie: cookieOf(setCookie)! });
    expect(me.status).toBe(200);
    expect(me.body.account.id).toBe(session.accountId);

    const after = (await call("/v1/dash/passkeys", { cookie: session.cookie })).body.passkeys[0];
    expect(after.last_used_at).toBeGreaterThan(0);
  });

  it("rotates the cookie: signing in with a passkey ends the session the browser presented", async () => {
    const old = await signIn();
    const auth = new SoftAuthenticator();
    await register(old, auth);
    const { challengeId, options } = await signInOptions();
    const res = await call("/auth/passkey/verify", { json: { challengeId, response: auth.assert(options) }, cookie: old.cookie });
    expect(res.status).toBe(200);
    expect((await call("/v1/dash/me", { cookie: old.cookie })).status).toBe(401);
    expect((await call("/v1/dash/me", { cookie: cookieOf(res.headers.get("Set-Cookie"))! })).status).toBe(200);
  });

  it("offers discoverable credentials, ES256 and EdDSA only, and excludes the passkeys already held", async () => {
    const session = await signIn();
    const first = new SoftAuthenticator();
    const { options } = await register(session, first);
    expect(options.rp.id).toBe("getmental.dev");
    expect(options.authenticatorSelection).toMatchObject({ residentKey: "required", userVerification: "preferred" });
    expect(options.pubKeyCredParams.map((p: { alg: number }) => p.alg).sort((a: number, b: number) => a - b)).toEqual([-8, -7]);
    expect(options.attestation).toBe("none");
    expect(options.excludeCredentials).toEqual([]);

    const second = await call("/v1/dash/passkeys/register/options", { json: {}, cookie: session.cookie });
    expect(second.body.options.excludeCredentials.map((c: { id: string }) => c.id)).toEqual([first.id]);
  });

  it("accepts an EdDSA passkey and refuses an RS256 one", async () => {
    const session = await signIn();
    const eddsa = new SoftAuthenticator({ alg: "EdDSA" });
    expect((await register(session, eddsa, "key")).res.status).toBe(200);
    expect((await signInWith(eddsa)).status).toBe(200);

    const rsa = new SoftAuthenticator({ alg: "RS256" });
    const { res } = await register(session, rsa, "rsa");
    expect(res.status).toBe(400);
    expect((await call("/v1/dash/passkeys", { cookie: session.cookie })).body.passkeys).toHaveLength(1);
  });

  it("refuses a registration made for another origin or relying party, and stores nothing", async () => {
    const session = await signIn();
    for (const bad of [{ origin: "https://evil.example" }, { rpID: "evil.example" }]) {
      const auth = new SoftAuthenticator(bad);
      const { res } = await register(session, auth);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("bad_request");
    }
    expect((await call("/v1/dash/passkeys", { cookie: session.cookie })).body.passkeys).toEqual([]);
    expect(await kinds(session)).not.toContain("passkey.added");
  });

  it("uses a registration challenge once, and refuses it after five minutes", async () => {
    const session = await signIn();
    const auth = new SoftAuthenticator();
    const options = await call("/v1/dash/passkeys/register/options", { json: {}, cookie: session.cookie });
    const response = auth.register(options.body.options);
    const first = await call("/v1/dash/passkeys/register/verify", { json: { name: "a", response }, cookie: session.cookie });
    expect(first.status).toBe(200);
    const replay = await call("/v1/dash/passkeys/register/verify", { json: { name: "b", response }, cookie: session.cookie });
    expect(replay.status).toBe(400);

    const other = new SoftAuthenticator();
    const stale = await call("/v1/dash/passkeys/register/options", { json: {}, cookie: session.cookie });
    await db().prepare("UPDATE webauthn_challenges SET expires_at = ? WHERE account_id = ?").bind(Date.now() - 1, session.accountId).run();
    const expired = await call("/v1/dash/passkeys/register/verify", {
      json: { name: "late", response: other.register(stale.body.options) },
      cookie: session.cookie,
    });
    expect(expired.status).toBe(400);
    expect((await call("/v1/dash/passkeys", { cookie: session.cookie })).body.passkeys).toHaveLength(1);
  });

  it("keeps one open registration per account: a newer options call replaces the older challenge", async () => {
    const session = await signIn();
    const auth = new SoftAuthenticator();
    const older = await call("/v1/dash/passkeys/register/options", { json: {}, cookie: session.cookie });
    await call("/v1/dash/passkeys/register/options", { json: {}, cookie: session.cookie });
    const res = await call("/v1/dash/passkeys/register/verify", {
      json: { name: "old", response: auth.register(older.body.options) },
      cookie: session.cookie,
    });
    expect(res.status).toBe(400);
    const open = await db().prepare("SELECT COUNT(*) AS n FROM webauthn_challenges WHERE account_id = ?").bind(session.accountId).first<{ n: number }>();
    expect(open!.n).toBe(0);
  });

  it("refuses a registration without a usable name or response", async () => {
    const session = await signIn();
    const auth = new SoftAuthenticator();
    const options = await call("/v1/dash/passkeys/register/options", { json: {}, cookie: session.cookie });
    const response = auth.register(options.body.options);
    expect((await call("/v1/dash/passkeys/register/verify", { json: { response }, cookie: session.cookie })).status).toBe(400);
    expect((await call("/v1/dash/passkeys/register/verify", { json: { name: "x".repeat(65), response }, cookie: session.cookie })).status).toBe(400);
    expect((await call("/v1/dash/passkeys/register/verify", { json: { name: "ok" }, cookie: session.cookie })).status).toBe(400);
    expect((await call("/v1/dash/passkeys/register/verify", { json: { name: "ok", response: "nope" }, cookie: session.cookie })).status).toBe(400);
  });

  it("refuses the same authenticator on a second account", async () => {
    const a = await signIn();
    const b = await signIn();
    const auth = new SoftAuthenticator();
    expect((await register(a, auth)).res.status).toBe(200);
    const { res } = await register(b, auth);
    expect(res.status).toBe(409);
    expect((await call("/v1/dash/passkeys", { cookie: b.cookie })).body.passkeys).toEqual([]);
  });

  it("holds at most 20 passkeys per account", async () => {
    const session = await signIn();
    for (let i = 0; i < 19; i++) {
      await db()
        .prepare("INSERT INTO webauthn_credentials (id, account_id, public_key, sign_count, name, created_at) VALUES (?, ?, 'k', 0, ?, ?)")
        .bind(`filler-${unique()}`, session.accountId, `f${i}`, Date.now())
        .run();
    }
    expect((await register(session, new SoftAuthenticator(), "twentieth")).res.status).toBe(200);
    const options = await call("/v1/dash/passkeys/register/options", { json: {}, cookie: session.cookie });
    expect(options.status).toBe(409);
  });

  it("deletes a passkey, writes a passkey.removed notice and stops it signing in", async () => {
    const session = await signIn();
    const auth = new SoftAuthenticator();
    await register(session, auth, "old phone");
    const res = await call(`/v1/dash/passkeys/${auth.id}`, { method: "DELETE", cookie: session.cookie });
    expect(res.status).toBe(200);
    expect((await call("/v1/dash/passkeys", { cookie: session.cookie })).body.passkeys).toEqual([]);
    expect((await notices(session)).find((n) => n.kind === "passkey.removed")!.detail).toEqual({ name: "old phone" });
    expect((await signInWith(auth)).status).toBe(401);
    expect((await call(`/v1/dash/passkeys/${auth.id}`, { method: "DELETE", cookie: session.cookie })).status).toBe(404);
  });

  it("does not let another account rename or delete a passkey", async () => {
    const owner = await signIn();
    const other = await signIn();
    const auth = new SoftAuthenticator();
    await register(owner, auth, "mine");
    const rename = await call(`/v1/dash/passkeys/${auth.id}/rename`, { json: { name: "stolen" }, cookie: other.cookie });
    expect(rename.status).toBe(404);
    const remove = await call(`/v1/dash/passkeys/${auth.id}`, { method: "DELETE", cookie: other.cookie });
    expect(remove.status).toBe(404);
    expect((await call("/v1/dash/passkeys", { cookie: other.cookie })).body.passkeys).toEqual([]);
    const mine = (await call("/v1/dash/passkeys", { cookie: owner.cookie })).body.passkeys;
    expect(mine).toHaveLength(1);
    expect(mine[0].name).toBe("mine");
    expect(await kinds(other)).not.toContain("passkey.removed");
    expect((await signInWith(auth)).status).toBe(200);
  });

  it("needs a session and the service origin on every dashboard route", async () => {
    const session = await signIn();
    const cases: [string, string, unknown][] = [
      ["POST", "/v1/dash/passkeys/register/options", {}],
      ["POST", "/v1/dash/passkeys/register/verify", { name: "x", response: {} }],
      ["GET", "/v1/dash/passkeys", undefined],
      ["POST", "/v1/dash/passkeys/abc/rename", { name: "x" }],
      ["DELETE", "/v1/dash/passkeys/abc", undefined],
    ];
    for (const [method, path, json] of cases) {
      expect((await call(path, { method, json })).status, `${method} ${path}`).toBe(401);
    }
    expect((await call("/v1/dash/passkeys/register/options", { json: {}, cookie: session.cookie, origin: "https://evil.example" })).status).toBe(403);
    expect((await call("/v1/dash/passkeys/abc", { method: "DELETE", cookie: session.cookie, origin: false })).status).toBe(403);
  });

  it("deletes passkeys and challenges with the account", async () => {
    const session = await signIn();
    await register(session, new SoftAuthenticator());
    await call("/v1/dash/passkeys/register/options", { json: {}, cookie: session.cookie });
    expect((await call("/v1/dash/account/delete", { json: { confirm: "DELETE" }, cookie: session.cookie })).status).toBe(200);
    const left = await db().prepare("SELECT (SELECT COUNT(*) FROM webauthn_credentials WHERE account_id = ?1) + (SELECT COUNT(*) FROM webauthn_challenges WHERE account_id = ?1) AS n").bind(session.accountId).first<{ n: number }>();
    expect(left!.n).toBe(0);
  });
});

describe("passkey sign-in", () => {
  it("offers usernameless options: no allow-list, preferred user verification, this relying party", async () => {
    const { options, challengeId } = await signInOptions();
    expect(options.rpId).toBe("getmental.dev");
    expect(options.allowCredentials ?? []).toEqual([]);
    expect(options.userVerification).toBe("preferred");
    expect(challengeId).toMatch(/^wch_[A-Za-z0-9]{20}$/);
    const row = await db().prepare("SELECT purpose, account_id, expires_at FROM webauthn_challenges WHERE id = ?").bind(challengeId).first<{ purpose: string; account_id: string | null; expires_at: number }>();
    expect(row).toMatchObject({ purpose: "login", account_id: null });
    expect(row!.expires_at - Date.now()).toBeGreaterThan(4 * 60_000);
    expect(row!.expires_at - Date.now()).toBeLessThanOrEqual(5 * 60_000);
  });

  it("refuses an assertion signed for another origin or relying party", async () => {
    const session = await signIn();
    const auth = new SoftAuthenticator();
    await register(session, auth);
    expect((await signInWith(auth, { origin: "https://evil.example" })).status).toBe(401);

    auth.rpIDOverride = "evil.example";
    expect((await signInWith(auth)).status).toBe(401);
    auth.rpIDOverride = undefined;
    expect((await signInWith(auth)).status).toBe(200);
  });

  it("refuses everything when the server is configured for a different origin or relying party", async () => {
    const session = await signIn();
    const auth = new SoftAuthenticator();
    await register(session, auth);
    expect((await signInWith(auth, {}, envWith({ RP_ORIGIN: "https://other.example" }))).status).toBe(401);
    expect((await signInWith(auth, {}, envWith({ RP_ID: "other.example" }))).status).toBe(401);
    expect((await signInWith(auth)).status).toBe(200);
  });

  it("fails closed without relying-party settings", async () => {
    const res = await call("/auth/passkey/options", { json: {}, env: envWith({ RP_ID: undefined }) });
    expect(res.status).toBe(500);
  });

  it("uses a challenge once: a replayed assertion is refused", async () => {
    const session = await signIn();
    const auth = new SoftAuthenticator();
    await register(session, auth);
    const { challengeId, options } = await signInOptions();
    const response = auth.assert(options);
    expect((await call("/auth/passkey/verify", { json: { challengeId, response } })).status).toBe(200);
    expect((await call("/auth/passkey/verify", { json: { challengeId, response } })).status).toBe(401);
  });

  it("burns the challenge on a failed attempt, so a bad signature cannot be retried", async () => {
    const session = await signIn();
    const auth = new SoftAuthenticator();
    await register(session, auth);
    const { challengeId, options } = await signInOptions();
    const bad = auth.assert(options, { origin: "https://evil.example" });
    expect((await call("/auth/passkey/verify", { json: { challengeId, response: bad } })).status).toBe(401);
    expect((await call("/auth/passkey/verify", { json: { challengeId, response: auth.assert(options) } })).status).toBe(401);
  });

  it("refuses an expired challenge", async () => {
    const session = await signIn();
    const auth = new SoftAuthenticator();
    await register(session, auth);
    const { challengeId, options } = await signInOptions();
    await db().prepare("UPDATE webauthn_challenges SET expires_at = ? WHERE id = ?").bind(Date.now() - 1, challengeId).run();
    expect((await call("/auth/passkey/verify", { json: { challengeId, response: auth.assert(options) } })).status).toBe(401);
  });

  it("refuses a registration challenge used as a sign-in challenge", async () => {
    const session = await signIn();
    const auth = new SoftAuthenticator();
    await register(session, auth);
    const reg = await call("/v1/dash/passkeys/register/options", { json: {}, cookie: session.cookie });
    const row = await db().prepare("SELECT id FROM webauthn_challenges WHERE account_id = ?").bind(session.accountId).first<{ id: string }>();
    const res = await call("/auth/passkey/verify", { json: { challengeId: row!.id, response: auth.assert(reg.body.options) } });
    expect(res.status).toBe(401);
  });

  it("answers an unknown credential, a bad signature and a missing challenge identically", async () => {
    const session = await signIn();
    const known = new SoftAuthenticator();
    await register(session, known);
    const unknown = new SoftAuthenticator();

    const a = await signInOptions();
    const unknownRes = await call("/auth/passkey/verify", { json: { challengeId: a.challengeId, response: unknown.assert(a.options) } });
    const b = await signInOptions();
    const forged = known.assert(b.options);
    forged.response.signature = unknown.assert(b.options).response.signature;
    const forgedRes = await call("/auth/passkey/verify", { json: { challengeId: b.challengeId, response: forged } });
    const noChallenge = await call("/auth/passkey/verify", { json: { challengeId: "wch_nope", response: known.assert(b.options) } });
    for (const r of [unknownRes, forgedRes, noChallenge]) {
      expect(r.status).toBe(401);
      expect(r.headers.get("Set-Cookie")).toBeNull();
    }
    expect(unknownRes.body).toEqual(forgedRes.body);
    expect(forgedRes.body).toEqual(noChallenge.body);
  });

  it("refuses a malformed verify body", async () => {
    expect((await call("/auth/passkey/verify", { json: { response: {} } })).status).toBe(400);
    expect((await call("/auth/passkey/verify", { json: { challengeId: "wch_x" } })).status).toBe(400);
    expect((await call("/auth/passkey/verify", { json: { challengeId: "wch_x", response: [] } })).status).toBe(400);
    expect((await call("/auth/passkey/verify", { rawBody: "not json" })).status).toBe(400);
  });

  it("does not sign in a deleted account", async () => {
    const session = await signIn();
    const auth = new SoftAuthenticator();
    await register(session, auth);
    await db().prepare("UPDATE accounts SET deleted_at = ? WHERE id = ?").bind(Date.now(), session.accountId).run();
    expect((await signInWith(auth)).status).toBe(401);
  });

  it("accepts a rising counter and a counter that stays zero", async () => {
    const counting = await signIn();
    const a = new SoftAuthenticator();
    await register(counting, a);
    for (const n of [1, 2, 7]) expect((await signInWith(a, { counter: n })).status).toBe(200);

    const zero = await signIn();
    const z = new SoftAuthenticator();
    await register(zero, z);
    for (let i = 0; i < 3; i++) expect((await signInWith(z, { counter: 0 })).status).toBe(200);
    expect(await kinds(zero)).not.toContain(COUNTER_NOTICE);
  });

  it("refuses a sign-count regression, leaves no session and writes a passkey.counter_regression notice", async () => {
    const session = await signIn();
    const auth = new SoftAuthenticator();
    await register(session, auth, "cloned key");
    expect((await signInWith(auth, { counter: 5 })).status).toBe(200);

    const lower = await signInWith(auth, { counter: 3 });
    expect(lower.status).toBe(401);
    expect(lower.headers.get("Set-Cookie")).toBeNull();
    const equal = await signInWith(auth, { counter: 5 });
    expect(equal.status).toBe(401);
    const reset = await signInWith(auth, { counter: 0 });
    expect(reset.status).toBe(401);

    const found = (await notices(session)).filter((n) => n.kind === COUNTER_NOTICE);
    expect(found).toHaveLength(3);
    expect(found[0].detail).toEqual({ name: "cloned key" });
    const stored = await db().prepare("SELECT sign_count FROM webauthn_credentials WHERE id = ?").bind(auth.id).first<{ sign_count: number }>();
    expect(stored!.sign_count).toBe(5);
    expect((await signInWith(auth, { counter: 6 })).status).toBe(200);
  });

  it("writes no regression notice for an assertion that does not verify", async () => {
    const session = await signIn();
    const auth = new SoftAuthenticator();
    await register(session, auth);
    expect((await signInWith(auth, { counter: 5 })).status).toBe(200);
    expect((await signInWith(auth, { counter: 2, origin: "https://evil.example" })).status).toBe(401);
    expect(await kinds(session)).not.toContain(COUNTER_NOTICE);
  });
});

describe("passkey public routes: limits and housekeeping", () => {
  it("rate-limits options per IP, and shares one budget across an IPv6 /64", async () => {
    const ip = freshIp();
    const statuses: number[] = [];
    for (let i = 0; i < 40; i++) statuses.push((await call("/auth/passkey/options", { json: {}, ip })).status);
    expect(statuses.slice(0, 30).every((s) => s === 200)).toBe(true);
    expect(statuses).toContain(429);

    const v6: number[] = [];
    const net = (Date.now() % 65536).toString(16);
    for (let i = 0; i < 40; i++) v6.push((await call("/auth/passkey/options", { json: {}, ip: `2001:db8:${net}:ab::${(i + 1).toString(16)}` })).status);
    expect(v6.slice(0, 30).every((s) => s === 200)).toBe(true);
    expect(v6).toContain(429);
  });

  it("rate-limits verify per IP", async () => {
    const ip = freshIp();
    const statuses: number[] = [];
    for (let i = 0; i < 40; i++) statuses.push((await call("/auth/passkey/verify", { json: { challengeId: "wch_x", response: { id: "x", response: {} } }, ip })).status);
    expect(statuses.slice(0, 30).every((s) => s === 401)).toBe(true);
    expect(statuses).toContain(429);
  });

  it("answers a different network after one is limited", async () => {
    const ip = freshIp();
    for (let i = 0; i < 40; i++) await call("/auth/passkey/options", { json: {}, ip });
    expect((await call("/auth/passkey/options", { json: {}, ip })).status).toBe(429);
    expect((await call("/auth/passkey/options", { json: {} })).status).toBe(200);
  });

  it("needs the service origin on the public POST routes", async () => {
    expect((await call("/auth/passkey/options", { json: {}, origin: "https://evil.example" })).status).toBe(403);
    expect((await call("/auth/passkey/verify", { json: { challengeId: "x", response: {} }, origin: false })).status).toBe(403);
  });

  it("has the hourly cleanup purge expired challenges and keep live ones", async () => {
    const now = Date.now();
    const insert = (id: string, expires: number) =>
      db().prepare("INSERT INTO webauthn_challenges (id, account_id, challenge, purpose, expires_at) VALUES (?, NULL, 'c', 'login', ?)").bind(id, expires).run();
    await insert("wch_expired_a", now - 1);
    await insert("wch_expired_b", now - 60 * 60_000);
    await insert("wch_live_a", now + 60_000);
    await runCleanup(env, now);
    const left = await db().prepare("SELECT id FROM webauthn_challenges WHERE id LIKE 'wch_expired_%' OR id LIKE 'wch_live_%' ORDER BY id").all<{ id: string }>();
    expect(left.results.map((r) => r.id)).toEqual(["wch_live_a"]);
  });
});

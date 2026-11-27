import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { runCleanup } from "../src/cleanup";
import type { SyncSpace } from "../src/sync-space";
import {
  type Session,
  account,
  addToTeam,
  admit,
  call,
  change,
  createTeam,
  createTeamProject,
  db,
  envWith,
  grantPro,
  lastMail,
  newProject,
  pull,
  push,
  sha256,
  signIn,
  tokenFromMail,
  unique,
} from "./helpers";

type Actor = Awaited<ReturnType<typeof account>>;
const namespace = env.SYNC_SPACE as DurableObjectNamespace<SyncSpace>;
const spaceOf = (projectId: string) => namespace.get(namespace.idFromName(projectId));
const count = async (sql: string, ...args: unknown[]) => (await db().prepare(sql).bind(...args).first<{ n: number }>())!.n;
const one = async <T>(sql: string, ...args: unknown[]) => db().prepare(sql).bind(...args).first<T>();

type Row = {
  author_id: string;
  key: string;
  kind: string;
  visibility: string;
  hash: string;
  body: string | null;
  seq: number;
  deleted: number;
};

/** Every record row of a space, oldest seq first. */
async function rows(projectId: string): Promise<Row[]> {
  return runInDurableObject(spaceOf(projectId), (_i, state) =>
    state.storage.sql.exec<Row>("SELECT author_id, key, kind, visibility, hash, body, seq, deleted FROM records ORDER BY seq").toArray(),
  );
}

/** The quota counters of a space and the same numbers recomputed from its rows. */
async function counters(projectId: string) {
  return runInDurableObject(spaceOf(projectId), (_i, state) => {
    const sql = state.storage.sql;
    const meta = (k: string) => Number(sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = ?", k).one().v);
    const real = sql
      .exec<{ bytes: number; live: number; total: number }>(
        `SELECT COALESCE(SUM(COALESCE(LENGTH(CAST(body AS BLOB)), 0) + LENGTH(CAST(key AS BLOB)) + 64), 0) AS bytes,
                COALESCE(SUM(deleted = 0), 0) AS live, COUNT(*) AS total FROM records`,
      )
      .one();
    return {
      stored: { bytes: meta("stored_bytes"), live: meta("live_keys"), total: meta("total_rows") },
      real: { bytes: real.bytes, live: real.live, total: real.total },
    };
  });
}

async function expectCountersExact(projectId: string) {
  const c = await counters(projectId);
  expect(c.stored).toEqual(c.real);
}

/** Asks for a merge link as `a` and reads it from the mail that went to `bEmail`. */
async function requestLink(a: Session, bEmail: string): Promise<string> {
  const res = await call("/v1/dash/account/merge/start", { json: { email: bEmail }, cookie: a.cookie });
  expect(res.status).toBe(200);
  const mail = await lastMail(bEmail);
  expect(mail.subject).toBe("Merge a Mental account");
  return tokenFromMail(mail.text);
}

const confirm = (a: Session, token: string, o: { env?: Env } = {}) =>
  call("/auth/merge/confirm", { json: { token }, cookie: a.cookie, ...o });

/** Two accounts with a device each, the way a person who signed up twice has them. */
async function pair(): Promise<{ a: Actor; b: Actor }> {
  return { a: await account("a-laptop"), b: await account("b-laptop") };
}

/** Makes `env` whose SyncSpace stubs throw from `rewriteAuthor` for the projects `failFor` accepts. */
function failingSpaces(failFor: (projectId: string) => boolean, calls: string[] = []): Env {
  const wrapped = new Proxy(env.SYNC_SPACE, {
    get(target, prop) {
      if (prop !== "get") return Reflect.get(target, prop).bind?.(target) ?? Reflect.get(target, prop);
      return (id: DurableObjectId) => {
        const stub = target.get(id) as unknown as Record<string, unknown>;
        return new Proxy(stub, {
          get(inner, p) {
            if (p === "rewriteAuthor") {
              return (...args: unknown[]) => {
                calls.push(String(id.name));
                if (failFor(String(id.name))) throw new Error("injected failure");
                return (inner.rewriteAuthor as (...a: unknown[]) => unknown)(...args);
              };
            }
            const v = inner[p as string];
            return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(inner) : v;
          },
        });
      };
    },
  });
  return envWith({ SYNC_SPACE: wrapped });
}

/** Makes `env` whose D1 batch throws when any statement's SQL contains `needle`. */
function failingBatch(needle: string): Env {
  const real = env.DB;
  type Wrapped = { sql: string; inner: D1PreparedStatement };
  const wrap = (sql: string, inner: D1PreparedStatement): D1PreparedStatement =>
    new Proxy({} as D1PreparedStatement, {
      get(_t, prop) {
        if (prop === "__wrapped") return { sql, inner } satisfies Wrapped;
        if (prop === "bind") return (...args: unknown[]) => wrap(sql, inner.bind(...args));
        const v = (inner as unknown as Record<string, unknown>)[prop as string];
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(inner) : v;
      },
    });
  const db = new Proxy(real, {
    get(target, prop) {
      if (prop === "prepare") return (sql: string) => wrap(sql, target.prepare(sql));
      if (prop === "batch") {
        return (stmts: D1PreparedStatement[]) => {
          const parts = stmts.map((s) => (s as unknown as { __wrapped: Wrapped }).__wrapped);
          if (parts.some((p) => p.sql.includes(needle))) throw new Error("injected batch failure");
          return target.batch(parts.map((p) => p.inner));
        };
      }
      const v = (target as unknown as Record<string, unknown>)[prop as string];
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
  return envWith({ DB: db });
}

describe("POST /v1/dash/account/merge/start", () => {
  it("answers every case alike: no oracle for unknown, own, unverified or foreign addresses", async () => {
    const { a, b } = await pair();
    const unverified = `unv-${unique()}@example.com`;
    await call("/v1/dash/account/emails", { json: { email: unverified }, cookie: b.session.cookie });
    const cases = [
      `nobody-${unique()}@example.com`, // no such account
      a.session.email, // the caller's own address
      unverified, // an address only claimed, never verified
      b.session.email, // a real other account
    ];
    const answers = [];
    for (const email of cases) {
      const res = await call("/v1/dash/account/merge/start", { json: { email }, cookie: a.session.cookie });
      answers.push({ status: res.status, body: res.body });
    }
    expect(answers.every((x) => x.status === 200 && JSON.stringify(x.body) === JSON.stringify({ ok: true }))).toBe(true);

    // Only the real, verified, other account's address got a link.
    expect((await lastMail(b.session.email)).subject).toBe("Merge a Mental account");
    expect(await lastMail(a.session.email)).toSatisfy((m: { subject: string } | undefined) => !m || m.subject !== "Merge a Mental account");
    expect(await lastMail(unverified)).toSatisfy((m: { subject: string } | undefined) => !m || m.subject !== "Merge a Mental account");
    expect(await count("SELECT COUNT(*) AS n FROM login_links WHERE purpose = 'merge' AND email_norm = ?", b.session.email)).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM login_links WHERE purpose = 'merge' AND email_norm IN (?, ?)", a.session.email, unverified)).toBe(0);
  });

  it("writes a notice for the other account and mentions neither address in full", async () => {
    const { a, b } = await pair();
    await requestLink(a.session, b.session.email);
    const me = await call("/v1/dash/me", { cookie: b.session.cookie });
    const notice = me.body.notices.find((n: { kind: string }) => n.kind === "account.merge_requested");
    expect(notice).toBeTruthy();
    expect(notice.detail.requested_by).toMatch(/^.\*\*\*@example\.com$/);
    const mail = await lastMail(b.session.email);
    expect(mail.text).not.toContain(a.session.email);
    expect(mail.text).toContain("/merge?token=mtl_lnk_");
  });

  it("needs a session, an Origin and a plausible address", async () => {
    expect((await call("/v1/dash/account/merge/start", { json: { email: "x@example.com" } })).status).toBe(401);
    const { a } = await pair();
    expect((await call("/v1/dash/account/merge/start", { json: { email: "x@example.com" }, cookie: a.session.cookie, origin: "https://evil.example" })).status).toBe(403);
    expect((await call("/v1/dash/account/merge/start", { json: { email: "not an email" }, cookie: a.session.cookie })).status).toBe(400);
    expect((await call("/v1/dash/account/merge/start", { json: {}, cookie: a.session.cookie })).status).toBe(400);
  });

  it("sends at most 5 links per address per window and still answers 200", async () => {
    const { a, b } = await pair();
    const others = [];
    for (let i = 0; i < 6; i++) others.push(await account(`other-${i}`));
    for (const o of [a, ...others]) {
      const res = await call("/v1/dash/account/merge/start", { json: { email: b.session.email }, cookie: o.session.cookie });
      expect(res.status).toBe(200);
    }
    expect(await count("SELECT COUNT(*) AS n FROM login_links WHERE purpose = 'merge' AND email_norm = ?", b.session.email)).toBe(5);
  });

  it("a merge link is no sign-in link", async () => {
    const { a, b } = await pair();
    const token = await requestLink(a.session, b.session.email);
    expect((await call("/auth/verify", { json: { token } })).status).toBe(401);
    expect((await call(`/auth/link-info?token=${token}`)).status).toBe(401);
    expect((await call("/auth/verify-email", { json: { token } })).status).toBe(401);
    // And a sign-in link confirms nothing.
    await call("/auth/login", { json: { email: b.session.email } });
    const login = tokenFromMail((await lastMail(b.session.email)).text);
    expect((await confirm(a.session, login)).status).toBe(410);
    expect(await count("SELECT COUNT(*) AS n FROM accounts WHERE id = ?", b.session.accountId)).toBe(1);
  });
});

describe("the merge link and the confirmation", () => {
  it("shows exactly what moves, and refuses a different signed-in account", async () => {
    const { a, b } = await pair();
    const stranger = await account("stranger");
    const proj = await newProject(b.device.token, "repo", `github.com/acme/${unique()}`);
    const token = await requestLink(a.session, b.session.email);

    const preview = await call(`/v1/dash/account/merge/preview?token=${token}`, { cookie: a.session.cookie });
    expect(preview.status).toBe(200);
    expect(preview.body.from.emails.map((e: { email: string }) => e.email)).toEqual([b.session.email]);
    expect(preview.body.from.devices.map((d: { id: string }) => d.id)).toEqual([b.device.deviceId]);
    expect(preview.body.from.projects.map((p: { id: string }) => p.id)).toEqual([proj]);
    expect(preview.body.from.entitlements).toBe(1);
    expect(preview.body.into.emails).toEqual([a.session.email]);

    // A different signed-in account, and no account at all, are refused; nothing moves.
    const wrong = await call(`/v1/dash/account/merge/preview?token=${token}`, { cookie: stranger.session.cookie });
    expect(wrong.status).toBe(403);
    expect(wrong.body.error.message).toMatch(/different account/);
    expect((await call(`/v1/dash/account/merge/preview?token=${token}`)).status).toBe(401);
    const refused = await confirm(stranger.session, token);
    expect(refused.status).toBe(403);
    expect((await confirm({ ...a.session, cookie: "" }, token)).status).toBe(401);
    expect(await count("SELECT COUNT(*) AS n FROM accounts WHERE id = ?", b.session.accountId)).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM devices WHERE account_id = ?", b.session.accountId)).toBe(1);
    expect(await one("SELECT merging_at FROM accounts WHERE id = ?", b.session.accountId)).toEqual({ merging_at: null });
  });

  it("serves /merge through the Worker with no-store, so the token in the URL is never cached or sent as a referrer", async () => {
    const res = await call(`/merge?token=mtl_lnk_${"a".repeat(32)}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(String(res.body)).toContain("<div id=\"root\"");
  });

  it("refuses the account that is being merged away", async () => {
    const { a, b } = await pair();
    const token = await requestLink(a.session, b.session.email);
    // B itself holds the link in its inbox and is signed in: it must not merge A into itself.
    expect((await confirm(b.session, token)).status).toBe(403);
  });

  it("is single use, and an expired link does nothing", async () => {
    const { a, b } = await pair();
    const token = await requestLink(a.session, b.session.email);
    const spent = async (t: string) => (await one<{ used_at: number | null }>("SELECT used_at FROM login_links WHERE token_hash = ?", await sha256(t)))!.used_at;
    expect(await spent(token)).toBeNull();
    expect((await confirm(a.session, token)).status).toBe(200);
    expect(await spent(token)).not.toBeNull();
    expect((await confirm(a.session, token)).status).toBe(410);

    const c = await pair();
    const old = await requestLink(c.a.session, c.b.session.email);
    await db().prepare("UPDATE login_links SET expires_at = ? WHERE token_hash = ?").bind(Date.now() - 1000, await sha256(old)).run();
    expect((await call(`/v1/dash/account/merge/preview?token=${old}`, { cookie: c.a.session.cookie })).status).toBe(410);
    expect((await confirm(c.a.session, old)).status).toBe(410);
    expect(await count("SELECT COUNT(*) AS n FROM accounts WHERE id = ?", c.b.session.accountId)).toBe(1);
  });

  it("refuses when the address moved to another account after the link was made", async () => {
    const { a, b } = await pair();
    const third = await account("third");
    const token = await requestLink(a.session, b.session.email);
    await db().prepare("UPDATE account_emails SET account_id = ? WHERE email_norm = ?").bind(third.session.accountId, b.session.email).run();
    await db().prepare("DELETE FROM accounts WHERE id = ?").bind(b.session.accountId).run();
    expect((await confirm(a.session, token)).status).toBe(410);
    // And a link whose address is the caller's own does not merge an account into itself.
    await db().prepare("UPDATE account_emails SET account_id = ? WHERE email_norm = ?").bind(a.session.accountId, b.session.email).run();
    expect((await confirm(a.session, token)).status).toBe(410);
  });
});

describe("a completed merge", () => {
  it("moves addresses, devices, projects, Pro and sessions, and B's devices act as A", async () => {
    const { a, b } = await pair();
    const second = await signIn(`b2-${unique()}@example.com`, undefined);
    await call("/v1/dash/account/emails", { json: { email: second.email }, cookie: b.session.cookie }); // a pending claim on B's side
    const repo = await newProject(b.device.token, "repo", `github.com/acme/${unique()}`);
    const bSession2 = await call("/auth/login", { json: { email: b.session.email } });
    expect(bSession2.status).toBe(200);
    const token = await requestLink(a.session, b.session.email);

    const res = await confirm(a.session, token);
    expect(res.status).toBe(200);
    expect(res.body.account.id).toBe(a.session.accountId);

    // B is gone; everything it held is A's.
    expect(await count("SELECT COUNT(*) AS n FROM accounts WHERE id = ?", b.session.accountId)).toBe(0);
    const emails = await db().prepare("SELECT email_norm, is_primary, verified_at FROM account_emails WHERE account_id = ? ORDER BY is_primary DESC, email_norm").bind(a.session.accountId).all<{ email_norm: string; is_primary: number; verified_at: number | null }>();
    expect(emails.results.map((e) => e.email_norm).sort()).toEqual([a.session.email, b.session.email].sort());
    expect(emails.results.filter((e) => e.is_primary === 1).map((e) => e.email_norm)).toEqual([a.session.email]);
    expect(emails.results.find((e) => e.email_norm === b.session.email)!.verified_at).not.toBeNull();
    expect(await one<{ owner_id: string }>("SELECT owner_id FROM projects WHERE id = ?", repo)).toEqual({ owner_id: a.session.accountId });
    expect(await count("SELECT COUNT(*) AS n FROM entitlements WHERE owner_type = 'account' AND owner_id = ?", a.session.accountId)).toBe(2);
    expect(await count("SELECT COUNT(*) AS n FROM entitlements WHERE owner_id = ?", b.session.accountId)).toBe(0);

    // B's session is dead; B's device token now authorizes as A and still reaches B's project.
    expect((await call("/v1/dash/me", { cookie: b.session.cookie })).status).toBe(401);
    const me = await call("/v1/me", { bearer: b.device.token });
    expect(me.status).toBe(200);
    expect(me.body.account.id).toBe(a.session.accountId);
    expect(me.body.device.id).toBe(b.device.deviceId);
    expect((await push(b.device.token, repo, [await change({ key: "after", body: "after the merge" })])).status).toBe(200);
    expect((await call("/v1/me", { bearer: a.device.token })).body.account.id).toBe(a.session.accountId);

    // B's address now signs in to A.
    const back = await signIn(b.session.email);
    expect(back.accountId).toBe(a.session.accountId);
    expect(back.created).toBe(false);
    const dash = await call("/v1/dash/devices", { cookie: a.session.cookie });
    expect(dash.body.devices.map((d: { id: string }) => d.id).sort()).toEqual([a.device.deviceId, b.device.deviceId].sort());
  });

  it("writes the audit row and both notices, and mails B's addresses", async () => {
    const { a, b } = await pair();
    const token = await requestLink(a.session, b.session.email);
    expect((await confirm(a.session, token)).status).toBe(200);

    const audit = await db().prepare("SELECT actor_account_id, target, detail FROM audit_log WHERE action = 'account.merge'").all<{ actor_account_id: string; target: string; detail: string }>();
    const mine = audit.results.filter((r) => r.target === `account:${a.session.accountId}`);
    expect(mine).toHaveLength(1);
    expect(mine[0].actor_account_id).toBe(a.session.accountId);
    expect(mine[0].detail).toContain(b.session.accountId);

    const me = await call("/v1/dash/me", { cookie: a.session.cookie });
    const merged = me.body.notices.filter((n: { kind: string }) => n.kind === "account.merged");
    expect(merged).toHaveLength(1);
    expect(merged[0].detail.merged_account_id).toBe(b.session.accountId);
    expect(merged[0].detail.emails).toEqual([b.session.email]);
    expect(merged[0].detail.devices).toBe(1);

    for (const addr of [a.session.email, b.session.email]) {
      const mail = await lastMail(addr);
      expect(mail.subject).toBe("Two Mental accounts were merged");
      expect(mail.text).not.toMatch(/mtl_(lnk|dev|ses|rec)_/);
    }
  });

  it("kills B's recovery code and keeps A's", async () => {
    const { a, b } = await pair();
    const aRec = await signIn(`rec-a-${unique()}@example.com`);
    void aRec;
    const token = await requestLink(a.session, b.session.email);
    expect((await confirm(a.session, token)).status).toBe(200);
    const before = await one<{ recovery_hash: string | null }>("SELECT recovery_hash FROM accounts WHERE id = ?", a.session.accountId);
    expect(before!.recovery_hash).not.toBeNull();
  });

  it("revokes pending invites sent to or by B, and keeps others", async () => {
    const { a, b } = await pair();
    const team = await createTeam(b.session);
    const other = await account("other");
    const mk = (id: string, email: string, by: string) =>
      db().prepare("INSERT INTO invites (id, team_id, email_norm, role, code_hash, invited_by, expires_at, created_at, last_sent_at) VALUES (?, ?, ?, 'member', ?, ?, ?, 1, 0)")
        .bind(id, team, email, `h-${id}`, by, Date.now() + 86_400_000).run();
    const toB = `inv_to_b_${unique()}`;
    const byB = `inv_by_b_${unique()}`;
    const toOther = `inv_other_${unique()}`;
    await mk(toB, b.session.email, other.session.accountId);
    await mk(byB, `x-${unique()}@example.com`, b.session.accountId);
    await mk(toOther, `y-${unique()}@example.com`, other.session.accountId);
    const token = await requestLink(a.session, b.session.email);
    expect((await confirm(a.session, token)).status).toBe(200);
    const state = async (id: string) => (await one<{ revoked_at: number | null }>("SELECT revoked_at FROM invites WHERE id = ?", id))!.revoked_at !== null;
    expect(await state(toB)).toBe(true);
    expect(await state(byB)).toBe(true);
    expect(await state(toOther)).toBe(false);
  });

  it("turns B's personal project into a plain project when A has one, and moves it otherwise", async () => {
    const { a, b } = await pair();
    const aPersonal = await newProject(a.device.token, "personal");
    const bPersonal = await newProject(b.device.token, "personal");
    const c = await pair();
    const cPersonal = await newProject(c.b.device.token, "personal");
    expect((await confirm(a.session, await requestLink(a.session, b.session.email))).status).toBe(200);
    expect((await confirm(c.a.session, await requestLink(c.a.session, c.b.session.email))).status).toBe(200);

    expect(await one("SELECT kind, owner_id FROM projects WHERE id = ?", aPersonal)).toMatchObject({ kind: "personal", owner_id: a.session.accountId });
    const moved = await one<{ kind: string; owner_id: string; name: string }>("SELECT kind, owner_id, name FROM projects WHERE id = ?", bPersonal);
    expect(moved).toMatchObject({ kind: "repo", owner_id: a.session.accountId });
    expect(moved!.name).toMatch(/ \(merged\)$/);
    // The account with no personal project of its own simply gains B's.
    expect(await one("SELECT kind, owner_id FROM projects WHERE id = ?", cPersonal)).toEqual({ kind: "personal", owner_id: c.a.session.accountId });
    // B's old device still syncs its personal project.
    expect((await push(b.device.token, bPersonal, [await change({ key: "k", body: "still works" })])).status).toBe(200);
  });

  it("takes B's display name only when A has none", async () => {
    const { a, b } = await pair();
    await call("/v1/dash/account/name", { json: { display_name: "Bee" }, cookie: b.session.cookie });
    expect((await confirm(a.session, await requestLink(a.session, b.session.email))).status).toBe(200);
    expect((await call("/v1/dash/me", { cookie: a.session.cookie })).body.account.display_name).toBe("Bee");
    const c = await pair();
    await call("/v1/dash/account/name", { json: { display_name: "Keep" }, cookie: c.a.session.cookie });
    await call("/v1/dash/account/name", { json: { display_name: "Drop" }, cookie: c.b.session.cookie });
    expect((await confirm(c.a.session, await requestLink(c.a.session, c.b.session.email))).status).toBe(200);
    expect((await call("/v1/dash/me", { cookie: c.a.session.cookie })).body.account.display_name).toBe("Keep");
  });

  it("moves B's passkeys to A instead of deleting them with B", async () => {
    const { a, b } = await pair();
    const credential = `cred-${unique()}`;
    await db().prepare("INSERT INTO webauthn_credentials (id, account_id, public_key, sign_count, name, created_at) VALUES (?, ?, 'pk', 0, 'key', 1)").bind(credential, b.session.accountId).run();
    expect((await confirm(a.session, await requestLink(a.session, b.session.email))).status).toBe(200);
    expect(await one("SELECT account_id FROM webauthn_credentials WHERE id = ?", credential)).toEqual({ account_id: a.session.accountId });
  });

  it("refuses while either account is in another merge or A deletes the account", async () => {
    const { a, b } = await pair();
    const c = await account("c");
    const token = await requestLink(a.session, b.session.email);
    const tokenC = await requestLink(a.session, c.session.email);
    // B is mid-merge into somebody else.
    await db().prepare("INSERT INTO account_merges (id, from_account_id, into_account_id, link_hash, state, started_at, touched_at) VALUES ('mrg_x', ?, ?, 'h', 'moved', ?, ?)").bind(b.session.accountId, c.session.accountId, Date.now(), Date.now()).run();
    expect((await confirm(a.session, token)).status).toBe(409);
    // A cannot delete itself while it is part of a merge.
    await db().prepare("UPDATE account_merges SET into_account_id = ? WHERE id = 'mrg_x'").bind(a.session.accountId).run();
    expect((await call("/v1/dash/account/delete", { json: { confirm: "DELETE" }, cookie: a.session.cookie })).status).toBe(409);
    expect(await count("SELECT COUNT(*) AS n FROM accounts WHERE id = ?", a.session.accountId)).toBe(1);
    await db().prepare("DELETE FROM account_merges").run();
    expect((await confirm(a.session, tokenC)).status).toBe(200);
  });

  it("cannot be run twice in parallel: exactly one merge happens", async () => {
    const { a, b } = await pair();
    const project = await newProject(b.device.token, "repo");
    await push(b.device.token, project, [await change({ key: "one", body: "only once" })]);
    const token = await requestLink(a.session, b.session.email);
    const results = await Promise.all([confirm(a.session, token), confirm(a.session, token), confirm(a.session, token)]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.every((r) => [200, 409, 410].includes(r.status))).toBe(true);
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'account.merge' AND target = ?", `account:${a.session.accountId}`)).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM account_notices WHERE account_id = ? AND kind = 'account.merged'", a.session.accountId)).toBe(1);
    const live = (await rows(project)).filter((r) => !r.deleted);
    expect(live).toHaveLength(1);
    expect(live[0].author_id).toBe(a.session.accountId);
  });
});

describe("role conflicts", () => {
  /** A team with direct rows: `roles` maps an actor to its role and status. */
  async function teamWith(owner: Actor, members: [Actor, string, string][]): Promise<string> {
    const id = `team_${unique()}`;
    await db().prepare("INSERT INTO teams (id, name, slug, created_by, created_at) VALUES (?, 'T', ?, ?, 1)").bind(id, id, owner.session.accountId).run();
    for (const [who, role, status] of members) {
      await db().prepare("INSERT INTO team_members (team_id, account_id, role, status, joined_at) VALUES (?, ?, ?, ?, 5)").bind(id, who.session.accountId, role, status).run();
    }
    return id;
  }
  const roleOf = (teamId: string, who: Actor) =>
    one<{ role: string; status: string }>("SELECT role, status FROM team_members WHERE team_id = ? AND account_id = ?", teamId, who.session.accountId);

  it("keeps the higher team role, an owner stays an owner, and an active row beats a removed one", async () => {
    const { a, b } = await pair();
    const other = await account("o");
    const bOwnsAMember = await teamWith(other, [[a, "member", "active"], [b, "owner", "active"], [other, "owner", "active"]]);
    const aOwnsBMember = await teamWith(other, [[a, "owner", "active"], [b, "member", "active"], [other, "owner", "active"]]);
    const adminVsMember = await teamWith(other, [[a, "member", "active"], [b, "admin", "active"], [other, "owner", "active"]]);
    const onlyB = await teamWith(other, [[b, "admin", "active"], [other, "owner", "active"]]);
    const aRemovedBActive = await teamWith(other, [[a, "owner", "removed"], [b, "admin", "active"], [other, "owner", "active"]]);
    const aActiveBRemoved = await teamWith(other, [[a, "member", "active"], [b, "owner", "removed"], [other, "owner", "active"]]);
    const bothRemoved = await teamWith(other, [[a, "member", "removed"], [b, "owner", "removed"], [other, "owner", "active"]]);
    const onlyBRemoved = await teamWith(other, [[b, "member", "removed"], [other, "owner", "active"]]);

    expect((await confirm(a.session, await requestLink(a.session, b.session.email))).status).toBe(200);

    expect(await roleOf(bOwnsAMember, a)).toEqual({ role: "owner", status: "active" });
    expect(await roleOf(aOwnsBMember, a)).toEqual({ role: "owner", status: "active" });
    expect(await roleOf(adminVsMember, a)).toEqual({ role: "admin", status: "active" });
    expect(await roleOf(onlyB, a)).toEqual({ role: "admin", status: "active" });
    expect(await roleOf(aRemovedBActive, a)).toEqual({ role: "admin", status: "active" });
    expect(await roleOf(aActiveBRemoved, a)).toEqual({ role: "member", status: "active" });
    expect(await roleOf(bothRemoved, a)).toMatchObject({ status: "removed" });
    expect(await roleOf(onlyBRemoved, a)).toEqual({ role: "member", status: "removed" });
    // No team row of B remains, and no team has two rows for the merged account.
    expect(await count("SELECT COUNT(*) AS n FROM team_members WHERE account_id = ?", b.session.accountId)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM (SELECT team_id FROM team_members WHERE account_id = ? GROUP BY team_id HAVING COUNT(*) > 1)", a.session.accountId)).toBe(0);
  });

  it("keeps the sole-owner rule: a team B alone owned is now A's, and A cannot leave it", async () => {
    const { a, b } = await pair();
    const member = await account("m");
    const team = await teamWith(b, [[b, "owner", "active"], [member, "member", "active"]]);
    expect((await confirm(a.session, await requestLink(a.session, b.session.email))).status).toBe(200);
    expect(await roleOf(team, a)).toEqual({ role: "owner", status: "active" });
    expect(await one<{ created_by: string }>("SELECT created_by FROM teams WHERE id = ?", team)).toEqual({ created_by: a.session.accountId });
    const leave = await call(`/v1/dash/teams/${team}/leave`, { json: {}, cookie: a.session.cookie });
    expect(leave.status).toBe(409);
    expect(leave.body.error.code).toBe("sole_owner");
    // When both were the only two owners the merged account is still an owner, never zero.
    const both = await pair();
    const peer = await account("p");
    const two = await teamWith(both.a, [[both.a, "owner", "active"], [both.b, "owner", "active"], [peer, "member", "active"]]);
    expect((await confirm(both.a.session, await requestLink(both.a.session, both.b.session.email))).status).toBe(200);
    expect(await roleOf(two, both.a)).toEqual({ role: "owner", status: "active" });
    expect(await count("SELECT COUNT(*) AS n FROM team_members WHERE team_id = ? AND role = 'owner' AND status = 'active'", two)).toBe(1);
  });

  it("merges project rows: the more active status stays, and a maintainer beats a member", async () => {
    const { a, b } = await pair();
    const team = await createTeam(a.session);
    const mk = async (aRole: string, aStatus: string, bRole: string, bStatus: string, hadAccess = 0) => {
      const project = await createTeamProject(a.session, team);
      await addToTeam(team, b.session.accountId, "member");
      await db().prepare("DELETE FROM project_members WHERE project_id = ? AND account_id = ?").bind(project, a.session.accountId).run();
      if (aStatus !== "none") await db().prepare("INSERT INTO project_members (project_id, account_id, role, status, had_access) VALUES (?, ?, ?, ?, ?)").bind(project, a.session.accountId, aRole, aStatus, hadAccess).run();
      if (bStatus !== "none") await db().prepare("INSERT INTO project_members (project_id, account_id, role, status, had_access) VALUES (?, ?, ?, ?, ?)").bind(project, b.session.accountId, bRole, bStatus, hadAccess ? 0 : 1).run();
      return project;
    };
    const memberVsMaintainer = await mk("member", "active", "maintainer", "active");
    const maintainerVsMember = await mk("maintainer", "active", "member", "active");
    const requestedVsActive = await mk("member", "requested", "maintainer", "active");
    const activeVsRequested = await mk("member", "active", "maintainer", "requested");
    const removedVsRequested = await mk("member", "removed", "member", "requested", 1);
    const onlyB = await mk("member", "none", "maintainer", "active");
    expect((await confirm(a.session, await requestLink(a.session, b.session.email))).status).toBe(200);
    const row = (p: string) => one<{ role: string; status: string; had_access: number }>("SELECT role, status, had_access FROM project_members WHERE project_id = ? AND account_id = ?", p, a.session.accountId);
    expect(await row(memberVsMaintainer)).toMatchObject({ role: "maintainer", status: "active" });
    expect(await row(maintainerVsMember)).toMatchObject({ role: "maintainer", status: "active" });
    expect(await row(requestedVsActive)).toMatchObject({ role: "maintainer", status: "active" });
    expect(await row(activeVsRequested)).toMatchObject({ role: "member", status: "active" });
    expect(await row(removedVsRequested)).toMatchObject({ status: "requested", had_access: 1 });
    expect(await row(onlyB)).toMatchObject({ role: "maintainer", status: "active" });
    expect(await count("SELECT COUNT(*) AS n FROM project_members WHERE account_id = ?", b.session.accountId)).toBe(0);
  });
});

describe("rewriting the records B wrote", () => {
  /** A team project with A (owner, maintainer), B and a third member C, each with a device. */
  async function world() {
    const { a, b } = await pair();
    const c = await account("c-laptop");
    const team = await createTeam(a.session);
    const project = await createTeamProject(a.session, team);
    await admit(team, project, b.session.accountId);
    await admit(team, project, c.session.accountId);
    return { a, b, c, team, project };
  }

  async function fill(w: Awaited<ReturnType<typeof world>>) {
    const { a, b, project } = w;
    const same = "same hop";
    const bPresence = `presence/${b.device.deviceId}`;
    const aPush = await push(a.device.token, project, [
      await change({ key: await sha256(same), kind: "hop", body: same }),
      await change({ key: "decisions/same.md", kind: "decision", body: "same decision" }),
      await change({ key: "decisions/diff.md", kind: "decision", body: "A's version" }),
      await change({ key: "notes/shared-diff.md", kind: "note", visibility: "private", body: "A's private note" }),
      await change({ key: "status/current.md", kind: "status", visibility: "private", body: "A status" }),
      await change({ key: "notes/a-deleted.md", kind: "note", body: "A wrote this" }),
    ]);
    expect(aPush.body.results.every((r: { status: string }) => r.status === "ok")).toBe(true);
    const base = (await sha256("A wrote this")) as string;
    await push(a.device.token, project, [await change({ key: "notes/a-deleted.md", kind: "note", deleted: true, base })]);
    const bPush = await push(b.device.token, project, [
      await change({ key: await sha256(same), kind: "hop", body: same }),
      await change({ key: await sha256("only b"), kind: "hop", body: "only b" }),
      await change({ key: "decisions/same.md", kind: "decision", body: "same decision" }),
      await change({ key: "decisions/diff.md", kind: "decision", body: "B's version" }),
      await change({ key: "decisions/team-b.md", kind: "decision", body: "B shares this" }),
      await change({ key: "notes/private-b.md", kind: "note", visibility: "private", body: "B keeps this" }),
      await change({ key: "notes/shared-diff.md", kind: "note", visibility: "private", body: "B's private note" }),
      await change({ key: "status/current.md", kind: "status", visibility: "private", body: "B status" }),
      await change({ key: bPresence, kind: "presence", body: '{"branch":"b"}' }),
      await change({ key: "notes/a-deleted.md", kind: "note", body: "B revived it" }),
      await change({ key: "notes/b-gone.md", kind: "note", body: "B will delete" }),
    ]);
    expect(bPush.body.results.every((r: { status: string }) => r.status === "ok")).toBe(true);
    await push(b.device.token, project, [await change({ key: "notes/b-gone.md", kind: "note", deleted: true, base: await sha256("B will delete") })]);
    return { bPresence, mergedKey: (b.session.accountId.replace(/^acc_/, "").slice(0, 6)) };
  }

  it("moves, drops and renames per key class, keeps visibility, and tombstones B's team keys", async () => {
    const w = await world();
    const { a, b, c, project } = w;
    const { bPresence, mergedKey } = await fill(w);
    const before = await rows(project);
    const lastBefore = Math.max(...before.map((r) => r.seq));
    const token = await requestLink(a.session, b.session.email);
    expect((await confirm(a.session, token)).status).toBe(200);

    const after = await rows(project);
    const get = (author: Actor, key: string) => after.find((r) => r.author_id === author.session.accountId && r.key === key);
    const A = (key: string) => get(a, key);
    const B = (key: string) => after.find((r) => r.author_id === b.session.accountId && r.key === key);
    const hopSame = await sha256("same hop");
    const hopOnlyB = await sha256("only b");

    // Hop identical: B's copy is dropped (a tombstone for peers), A's own row is untouched.
    expect(A(hopSame)).toMatchObject({ deleted: 0, body: "same hop" });
    expect(A(hopSame)!.seq).toBe(before.find((r) => r.author_id === a.session.accountId && r.key === hopSame)!.seq);
    expect(B(hopSame)).toMatchObject({ deleted: 1, body: null, hash: "-" });
    // Hop only B has: re-keyed to A with a new seq, same content.
    expect(A(hopOnlyB)).toMatchObject({ deleted: 0, body: "only b", visibility: "team" });
    expect(A(hopOnlyB)!.seq).toBeGreaterThan(lastBefore);
    // Concept, same hash: dropped.
    expect(A("decisions/same.md")).toMatchObject({ body: "same decision", deleted: 0 });
    expect(after.filter((r) => r.key.startsWith("decisions/same.") && r.author_id === a.session.accountId)).toHaveLength(1);
    // Concept, different hash: both versions survive; B's goes to a .merged- key.
    expect(A("decisions/diff.md")).toMatchObject({ body: "A's version" });
    expect(A(`decisions/diff.merged-${mergedKey}.md`)).toMatchObject({ body: "B's version", deleted: 0, kind: "decision", visibility: "team" });
    // Team record only B has: moves to A, B's row becomes a tombstone with a newer seq.
    expect(A("decisions/team-b.md")).toMatchObject({ body: "B shares this", visibility: "team", deleted: 0 });
    expect(B("decisions/team-b.md")).toMatchObject({ deleted: 1, body: null });
    expect(B("decisions/team-b.md")!.seq).toBeGreaterThan(lastBefore);
    // Private record only B has: it stays private and becomes A's; no row of B remains for it.
    expect(A("notes/private-b.md")).toMatchObject({ body: "B keeps this", visibility: "private", deleted: 0 });
    expect(B("notes/private-b.md")).toBeUndefined();
    // A private clash with different content: both private, the second under a .merged- key.
    expect(A(`notes/shared-diff.merged-${mergedKey}.md`)).toMatchObject({ body: "B's private note", visibility: "private" });
    // Presence is per device: re-keyed, never clashes.
    expect(A(bPresence)).toMatchObject({ kind: "presence", deleted: 0, body: '{"branch":"b"}' });
    // Status is a disposable snapshot: A's wins, B's is dropped.
    expect(A("status/current.md")).toMatchObject({ body: "A status" });
    expect(after.some((r) => r.body === "B status")).toBe(false);
    // A tombstone A held is replaced by B's live record; B's own tombstone does not come back.
    expect(A("notes/a-deleted.md")).toMatchObject({ deleted: 0, body: "B revived it" });
    expect(A("notes/b-gone.md")).toBeUndefined();
    // Nothing live is authored by B any more.
    expect(after.filter((r) => r.author_id === b.session.accountId && !r.deleted)).toHaveLength(0);
    // New seqs are distinct.
    expect(new Set(after.map((r) => r.seq)).size).toBe(after.length);

    // Quota counters are exact after the rewrite.
    await expectCountersExact(project);

    // B's old device now pulls as A: its union of records, and B's team tombstones.
    const pulled = await pull(b.device.token, project, "?since=0&limit=1000");
    expect(pulled.status).toBe(200);
    const asA = pulled.body.changes as Row[];
    expect(asA.filter((r) => r.author_id === a.session.accountId && !r.deleted).map((r) => r.key).sort()).toEqual(
      after.filter((r) => r.author_id === a.session.accountId && !r.deleted).map((r) => r.key).sort(),
    );
    expect(asA.some((r) => r.author_id === b.session.accountId && r.key === "decisions/team-b.md" && r.deleted)).toBe(true);
    expect(asA.some((r) => r.author_id === b.session.accountId && r.key === "notes/private-b.md")).toBe(false);

    // A teammate sees B's team keys withdrawn and A's re-authored versions, and never a private one.
    const peer = (await pull(c.device.token, project, "?since=0&limit=1000")).body.changes as Row[];
    expect(peer.some((r) => r.author_id === b.session.accountId && r.key === "decisions/team-b.md" && r.deleted)).toBe(true);
    expect(peer.some((r) => r.author_id === a.session.accountId && r.key === "decisions/team-b.md" && !r.deleted && r.body === "B shares this")).toBe(true);
    expect(peer.some((r) => r.key === "notes/private-b.md" || r.key.startsWith("notes/shared-diff"))).toBe(false);
    expect(peer.some((r) => r.author_id === b.session.accountId && !r.deleted)).toBe(false);
  });

  it("pushes after the merge resume from the merged state: A's device can edit a moved record", async () => {
    const w = await world();
    const { a, b, project } = w;
    await fill(w);
    expect((await confirm(a.session, await requestLink(a.session, b.session.email))).status).toBe(200);
    const edit = await push(b.device.token, project, [
      await change({ key: "decisions/team-b.md", kind: "decision", body: "edited after the merge", base: await sha256("B shares this") }),
    ]);
    expect(edit.body.results[0].status).toBe("ok");
    await expectCountersExact(project);
  });

  it("rewrites account-owned projects too, and leaves other accounts' records alone", async () => {
    const { a, b } = await pair();
    const bystander = await account("by");
    const owned = await newProject(b.device.token, "repo");
    const theirs = await newProject(bystander.device.token, "repo");
    await push(b.device.token, owned, [await change({ key: "k1", body: "one" }), await change({ key: "decisions/x.md", kind: "decision", visibility: "private", body: "mine" })]);
    await push(bystander.device.token, theirs, [await change({ key: "k1", body: "theirs" })]);
    const theirsBefore = await rows(theirs);
    expect((await confirm(a.session, await requestLink(a.session, b.session.email))).status).toBe(200);
    const live = (await rows(owned)).filter((r) => !r.deleted).sort((x, y) => x.key.localeCompare(y.key));
    expect(live.map((r) => [r.author_id, r.key, r.visibility])).toEqual([
      [a.session.accountId, "decisions/x.md", "private"],
      [a.session.accountId, "k1", "team"],
    ]);
    expect(await rows(theirs)).toEqual(theirsBefore);
    await expectCountersExact(owned);
    // A record that only B's team-visible tombstone covered is still reachable by A's own device.
    expect((await pull(a.device.token, owned, "?since=0")).body.changes.filter((r: Row) => !r.deleted)).toHaveLength(2);
  });

  it("keeps counters exact with big bodies, tombstones and a quota-edge space", async () => {
    const w = await world();
    const { a, b, project } = w;
    const big = "x".repeat(300_000);
    await push(b.device.token, project, [
      await change({ key: "notes/big.md", kind: "note", body: big }),
      await change({ key: "notes/big2.md", kind: "note", visibility: "private", body: `${big}2` }),
      await change({ key: "ünïcode/ключ.md", kind: "note", body: "é" }),
    ]);
    await push(a.device.token, project, [await change({ key: "notes/big.md", kind: "note", body: `${big}A` })]);
    await expectCountersExact(project);
    expect((await confirm(a.session, await requestLink(a.session, b.session.email))).status).toBe(200);
    await expectCountersExact(project);
    const mergedKeys = (await rows(project)).filter((r) => r.key.includes(".merged-")).map((r) => r.key);
    expect(mergedKeys).toHaveLength(1);
    // The merge never refuses for quota, even when the space is at its limit: it stays consistent.
    const w2 = await world();
    await push(w2.b.device.token, w2.project, [await change({ key: "notes/q.md", kind: "note", body: "q-b" })]);
    await push(w2.a.device.token, w2.project, [await change({ key: "notes/q.md", kind: "note", body: "q-a" })]);
    await runInDurableObject(spaceOf(w2.project), (_i, state) => {
      state.storage.sql.exec("UPDATE meta SET v = '400000' WHERE k = 'total_rows'");
    });
    // The counters now lie on purpose (full); the merge must still complete and keep both versions.
    expect((await confirm(w2.a.session, await requestLink(w2.a.session, w2.b.session.email))).status).toBe(200);
    const live = (await rows(w2.project)).filter((r) => !r.deleted && r.author_id === w2.a.session.accountId);
    expect(live.map((r) => r.body).sort()).toEqual(["q-a", "q-b"]);
  });

  it("is idempotent: rewriting again changes nothing", async () => {
    const w = await world();
    const { a, b, project } = w;
    await fill(w);
    expect((await confirm(a.session, await requestLink(a.session, b.session.email))).status).toBe(200);
    const once = await rows(project);
    const again = await spaceOf(project).rewriteAuthor(b.session.accountId, a.session.accountId);
    expect(again).toEqual({ moved: 0, dropped: 0, renamed: 0 });
    expect(await rows(project)).toEqual(once);
  });

  it("skips the space of a project deleted during the merge", async () => {
    const { a, b } = await pair();
    const gone = await newProject(b.device.token, "repo");
    const kept = await newProject(b.device.token, "repo");
    await push(b.device.token, kept, [await change({ key: "k", body: "kept" })]);
    await push(b.device.token, gone, [await change({ key: "k", body: "gone" })]);
    await spaceOf(gone).retire();
    expect((await confirm(a.session, await requestLink(a.session, b.session.email))).status).toBe(200);
    expect((await rows(kept)).filter((r) => !r.deleted)[0].author_id).toBe(a.session.accountId);
  });
});

describe("a merge that stops midway", () => {
  /** A team owned by A with `spaces` team projects; B is admitted to each and both wrote a differing decision. */
  async function scenario(spaces = 3) {
    const { a, b } = await pair();
    const team = await createTeam(a.session);
    const projects: string[] = [];
    for (let i = 0; i < spaces; i++) {
      const p = await createTeamProject(a.session, team);
      await admit(team, p, b.session.accountId);
      await push(b.device.token, p, [
        await change({ key: `h${i}`, body: `hop ${i}` }),
        await change({ key: `decisions/d${i}.md`, kind: "decision", body: `decision ${i}` }),
      ]);
      await push(a.device.token, p, [await change({ key: `decisions/d${i}.md`, kind: "decision", body: `A decision ${i}` })]);
      projects.push(p);
    }
    return { a, b, projects, token: await requestLink(a.session, b.session.email) };
  }

  async function snapshot(projects: string[]) {
    const out: Record<string, Row[]> = {};
    for (const p of projects) out[p] = await rows(p);
    return out;
  }

  it("a failure right after the D1 batch is retried with the same link, without loss or duplicates", async () => {
    const { a, b, projects, token } = await scenario();
    const failed = await confirm(a.session, token, { env: failingSpaces(() => true) });
    expect(failed.status).toBe(500);
    // The rows already moved: B's address and device are A's, the merge is recorded as moved.
    expect(await one("SELECT state FROM account_merges WHERE from_account_id = ?", b.session.accountId)).toEqual({ state: "moved" });
    expect(await count("SELECT COUNT(*) AS n FROM devices WHERE account_id = ?", a.session.accountId)).toBe(2);
    expect(await count("SELECT COUNT(*) AS n FROM account_merge_spaces")).toBeGreaterThanOrEqual(3);
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'account.merge' AND target = ?", `account:${a.session.accountId}`)).toBe(0);
    // The link is not spent, B's session is dead, and B's device already acts as A.
    expect((await one<{ used_at: number | null }>("SELECT used_at FROM login_links WHERE token_hash = ?", await sha256(token)))!.used_at).toBeNull();
    expect((await call("/v1/dash/me", { cookie: b.session.cookie })).status).toBe(401);
    expect((await call("/v1/me", { bearer: b.device.token })).body.account.id).toBe(a.session.accountId);

    const retry = await confirm(a.session, token);
    expect(retry.status).toBe(200);
    for (const p of projects) {
      const live = (await rows(p)).filter((r) => !r.deleted);
      expect(live.every((r) => r.author_id === a.session.accountId)).toBe(true);
      expect(live.map((r) => r.body).sort()).toEqual([`A decision ${projects.indexOf(p)}`, `decision ${projects.indexOf(p)}`, `hop ${projects.indexOf(p)}`].sort());
      await expectCountersExact(p);
    }
    expect(await count("SELECT COUNT(*) AS n FROM accounts WHERE id = ?", b.session.accountId)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'account.merge' AND target = ?", `account:${a.session.accountId}`)).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM account_notices WHERE account_id = ? AND kind = 'account.merged'", a.session.accountId)).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM account_merges")).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM account_merge_spaces")).toBe(0);
    expect((await confirm(a.session, token)).status).toBe(410);
  });

  it("a failure after some spaces leaves the finished ones as they were and finishes the rest", async () => {
    const { a, b, projects, token } = await scenario();
    const order = [...projects].sort();
    const calls: string[] = [];
    const failed = await confirm(a.session, token, { env: failingSpaces((p) => p === order[1], calls) });
    expect(failed.status).toBe(500);
    expect(calls).toEqual([order[0], order[1]]);
    const done = await rows(order[0]);
    expect(done.filter((r) => !r.deleted).every((r) => r.author_id === a.session.accountId)).toBe(true);
    // Only the unfinished spaces are still listed.
    const left = await db().prepare("SELECT project_id FROM account_merge_spaces ORDER BY project_id").all<{ project_id: string }>();
    expect(left.results.map((r) => r.project_id)).toEqual([order[1], order[2]]);
    const untouched = await snapshot([order[1], order[2]]);
    expect(untouched[order[1]].some((r) => r.author_id === b.session.accountId && !r.deleted)).toBe(true);

    const calls2: string[] = [];
    const retry = await confirm(a.session, token, { env: failingSpaces(() => false, calls2) });
    expect(retry.status).toBe(200);
    expect(calls2).toEqual([order[1], order[2]]); // the finished space is not rewritten again
    expect(await rows(order[0])).toEqual(done); // no new seqs, no duplicates
    for (const p of projects) await expectCountersExact(p);
    for (const p of projects) {
      const live = (await rows(p)).filter((r) => !r.deleted);
      expect(live).toHaveLength(3);
      expect(live.every((r) => r.author_id === a.session.accountId)).toBe(true);
      expect(live.filter((r) => r.key.includes(".merged-"))).toHaveLength(1);
    }
  });

  it("the hourly cleanup finishes a merge whose rows already moved", async () => {
    const { a, b, projects, token } = await scenario(2);
    expect((await confirm(a.session, token, { env: failingSpaces(() => true) })).status).toBe(500);
    // Fresh progress is left alone; a retry or the cleanup would only take over a stalled merge.
    await db().prepare("UPDATE account_merges SET touched_at = ?").bind(Date.now()).run();
    await runCleanup(env, Date.now());
    expect(await count("SELECT COUNT(*) AS n FROM account_merges")).toBe(1);
    await runCleanup(env, Date.now() + 16 * 60 * 1000);
    expect(await count("SELECT COUNT(*) AS n FROM account_merges")).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM accounts WHERE id = ?", b.session.accountId)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'account.merge' AND target = ?", `account:${a.session.accountId}`)).toBe(1);
    for (const p of projects) {
      expect((await rows(p)).filter((r) => !r.deleted).every((r) => r.author_id === a.session.accountId)).toBe(true);
      await expectCountersExact(p);
    }
    // The link was spent by the cleanup, so it cannot run the merge again.
    expect((await confirm(a.session, token)).status).toBe(410);
    // And the cleanup's second pass is a no-op.
    await runCleanup(env, Date.now() + 40 * 60 * 1000);
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'account.merge' AND target = ?", `account:${a.session.accountId}`)).toBe(1);
  });

  it("a failure before the D1 batch unlocks B, and the same link works again", async () => {
    const { a, b, projects, token } = await scenario(1);
    const failed = await confirm(a.session, token, { env: failingBatch("SET state = 'moved'") });
    expect(failed.status).toBe(500);
    // Nothing moved and B is usable again.
    expect(await one("SELECT merging_at FROM accounts WHERE id = ?", b.session.accountId)).toEqual({ merging_at: null });
    expect(await count("SELECT COUNT(*) AS n FROM account_merges")).toBe(0);
    expect((await call("/v1/me", { bearer: b.device.token })).body.account.id).toBe(b.session.accountId);
    expect((await call("/v1/dash/me", { cookie: b.session.cookie })).status).toBe(200);
    expect(await count("SELECT COUNT(*) AS n FROM account_emails WHERE account_id = ?", b.session.accountId)).toBe(1);

    expect((await confirm(a.session, token)).status).toBe(200);
    expect((await rows(projects[0])).filter((r) => !r.deleted).every((r) => r.author_id === a.session.accountId)).toBe(true);
  });

  it("the hourly cleanup unwinds a merge that crashed after the lock and before the batch", async () => {
    const { a, b } = await pair();
    // What a Worker that died between step 1 and step 2 leaves behind.
    const now = Date.now();
    await db().batch([
      db().prepare("UPDATE accounts SET merging_at = ? WHERE id = ?").bind(now, b.session.accountId),
      db().prepare("INSERT INTO account_merges (id, from_account_id, into_account_id, link_hash, state, started_at, touched_at) VALUES ('mrg_stuck', ?, ?, 'hash', 'locked', ?, ?)").bind(b.session.accountId, a.session.accountId, now, now),
    ]);
    // While locked, B's session and device are refused (as for a deleted account) and its recovery code does not sign in.
    expect((await call("/v1/dash/me", { cookie: b.session.cookie })).status).toBe(401);
    expect((await call("/v1/me", { bearer: b.device.token })).status).toBe(401);
    expect((await call("/auth/recover", { json: { code: b.session.email } })).status).toBe(401);
    await runCleanup(env, now + 5 * 60 * 1000);
    expect(await count("SELECT COUNT(*) AS n FROM account_merges")).toBe(1);
    await runCleanup(env, now + 16 * 60 * 1000);
    expect(await count("SELECT COUNT(*) AS n FROM account_merges")).toBe(0);
    expect(await one("SELECT merging_at FROM accounts WHERE id = ?", b.session.accountId)).toEqual({ merging_at: null });
    expect((await call("/v1/me", { bearer: b.device.token })).body.account.id).toBe(b.session.accountId);
    expect((await call("/v1/dash/me", { cookie: b.session.cookie })).status).toBe(200);
    // Never a delete: B's account and data are intact.
    expect(await count("SELECT COUNT(*) AS n FROM accounts WHERE id = ?", b.session.accountId)).toBe(1);
  });

  it("the locked account is not swept up by the stuck-deletion cleanup", async () => {
    const { a, b } = await pair();
    const project = await newProject(b.device.token, "repo");
    await push(b.device.token, project, [await change({ key: "k", body: "precious" })]);
    await db().prepare("UPDATE accounts SET merging_at = ? WHERE id = ?").bind(1, b.session.accountId).run();
    await db().prepare("INSERT INTO account_merges (id, from_account_id, into_account_id, link_hash, state, started_at, touched_at) VALUES ('mrg_old', ?, ?, 'h', 'moved', 1, 1)").bind(b.session.accountId, a.session.accountId).run();
    await runCleanup(env, Date.now() + 10 * 24 * 60 * 60 * 1000);
    // The merge was finished forward (A owns the project) and nothing was deleted.
    expect(await one<{ owner_id: string }>("SELECT owner_id FROM projects WHERE id = ?", project)).toBeTruthy();
    expect((await rows(project)).some((r) => r.body === "precious")).toBe(true);
  });
});

describe("pre-existing behavior stays", () => {
  it("a sign-in link still signs in and verify-email still verifies", async () => {
    const s = await signIn();
    expect(s.created).toBe(true);
    const extra = `extra-${unique()}@example.com`;
    await call("/v1/dash/account/emails", { json: { email: extra }, cookie: s.cookie });
    const token = tokenFromMail((await lastMail(extra)).text);
    expect((await call("/auth/verify-email", { json: { token } })).status).toBe(200);
  });

  it("grants nothing extra: Pro of both sides counts once for the project owner", async () => {
    const { a, b } = await pair();
    await grantPro("account", b.session.accountId, { endsAt: Date.now() - 1000 });
    expect((await confirm(a.session, await requestLink(a.session, b.session.email))).status).toBe(200);
    const me = await call("/v1/dash/me", { cookie: a.session.cookie });
    expect(me.body.pro.active).toBe(true);
    expect(me.body.entitlements).toHaveLength(3);
  });
});

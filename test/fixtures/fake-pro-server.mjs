/**
 * In-memory fake of the Mental Pro server (Appendix A of the Pro plan) for CLI tests.
 * Listens on 127.0.0.1 only. Tests toggle failure modes through the returned handle.
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";

const B62 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const USER_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";
const rand = (n, alphabet = B62) => Array.from(randomBytes(n), (b) => alphabet[b % alphabet.length]).join("");
const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

/**
 * @param {{
 *   interval?: number,
 *   expiresIn?: number,
 *   approveAfterPolls?: number | null,
 *   slowDownOnPolls?: number[],
 *   denyAfterPolls?: number | null,
 *   expireAfterPolls?: number | null,
 * }} [opts] Device-flow behavior. `approveAfterPolls: N` approves on the Nth token poll.
 */
export async function startFakeProServer(opts = {}) {
  const cfg = { interval: 1, expiresIn: 600, approveAfterPolls: 2, slowDownOnPolls: [], denyAfterPolls: null, expireAfterPolls: null, ...opts };
  const state = {
    /** Destroys the socket of this many next requests without an answer (a dropped keep-alive). */
    resetRequests: 0,
    /** @type {null | 401 | 402 | 426 | 429 | 500} Forces this status on every authenticated route. */
    forceStatus: null,
    /** Same as `forceStatus`, but only for /v1/spaces routes. */
    forceSpaceStatus: null,
    /** Sent as `X-Request-Id` on every answer. */
    requestId: /** @type {string | null} */ (null),
    /** Max records per space; a push of a new key beyond it is rejected with `quota_exceeded`. */
    quota: /** @type {number | null} */ (null),
    /** `changes` answers 500 whenever `limit` is above this value. */
    changes500AboveLimit: /** @type {number | null} */ (null),
    /** A `changes` page ends early once its rows reach this many bytes (server budget is 4 MiB). */
    changesByteBudget: 4 * 1024 * 1024,
    /** Runs after an answer to `changes` was made: what happens now is not in it. */
    onChanges: /** @type {null | (() => void)} */ (null),
    /** The presence route answers this status. */
    presenceStatus: /** @type {number | null} */ (null),
    /** Accounts without Pro get 402 on space routes. */
    proAccounts: new Set(["acc_default00000000000"]),
    /** Lapsed accounts in their grace period: account id → grace deadline (epoch ms). Reads work, pushes get 402 `pro_lapsed`. */
    graceAccounts: /** @type {Map<string, number>} */ (new Map()),
    /** Optional email per account, returned by `GET /v1/me`. */
    emails: /** @type {Map<string, string>} */ (new Map()),
    accounts: new Set(["acc_default00000000000"]),
    /** Live token hash (current, and the previous one of a pending rotation) → device. */
    devices: /** @type {Map<string, any>} */ (new Map()),
    /** Retired token hash → `{ dev, retiredAt }`, kept so a copy that presents one is caught (Appendix F7). */
    history: /** @type {Map<string, { dev: any, retiredAt: number }>} */ (new Map()),
    /** A retired token shown inside this window answers 401 `token_rotated` instead of revoking (matches the service's grace). */
    retiredGraceMs: 30 * 60_000,
    /** Dashboard notices the server wrote, e.g. `{ accountId, kind: 'device.cloned', deviceId }`. */
    notices: /** @type {Array<{ accountId: string, kind: string, deviceId: string }>} */ ([]),
    /** Rotations answered, for assertions. */
    rotations: 0,
    /** Holds each rotate answer this long, so a test can overlap two processes. */
    rotateDelayMs: 0,
    /** Runs after the server rotated and before the response is sent (a test can sabotage the client's save). */
    onRotate: /** @type {null | ((info: { deviceId: string, token: string }) => void)} */ (null),
    codes: /** @type {Map<string, any>} */ (new Map()),
    projects: /** @type {Map<string, any>} */ (new Map()),
    spaces: /** @type {Map<string, { lastSeq: number, records: Map<string, any> }>} */ (new Map()),
    members: /** @type {Map<string, Set<string>>} */ (new Map()),
    /**
     * Team syncs, by git origin. `members`: account id to its join (`generation` counts every change). `space`: what
     * others get, by `<author>|<key>`. `paused`: a refusal that keeps the notes, for example `{ reason: "unavailable" }`.
     */
    teams: /** @type {Map<string, { id: string, name: string, on: boolean, paused: { reason: string, url?: string } | null, spaceGeneration: number, lastSeq: number, purgedSeq: number, space: Map<string, any>, members: Map<string, { handle: string, status: string, generation: number }> }>} */ (new Map()),
    /** Copies stay in the author's own space until a test clears this. */
    holdCopies: false,
    /** `team` parts hold at most this many notes. */
    teamPageLimit: 500,
    /** Dashboard sessions: cookie value → account id. */
    sessions: /** @type {Map<string, string>} */ (new Map()),
    pollCount: 0,
    /** Milliseconds timestamp of each token poll. */
    pollTimes: /** @type {number[]} */ ([]),
    log: /** @type {Array<{ method: string, path: string, query: string, headers: Record<string, string>, raw: string, body: any }>} */ ([]),
  };

  const respond = (res, status, body) => {
    res.writeHead(status, { "Content-Type": "application/json", ...(state.requestId ? { "X-Request-Id": state.requestId } : {}) });
    res.end(JSON.stringify(body));
  };
  const fail = (res, status, code, message = code) => respond(res, status, { ok: false, error: { code, message } });
  const space = (projectId) => {
    let s = state.spaces.get(projectId);
    if (!s) state.spaces.set(projectId, (s = { lastSeq: 0, purgedSeq: 0, records: new Map(), outbox: new Map() }));
    return s;
  };

  /** Registers a device for `accountId`. Returns what the real server returns once. */
  function issueDevice(accountId, name = "test device") {
    const token = `mtl_dev_${rand(32)}`;
    const id = `dev_${rand(20)}`;
    const dev = { id, accountId, name, revokedAt: null, clonedAt: null, tokenHash: sha256(token), prevHash: null };
    state.devices.set(dev.tokenHash, dev);
    return { token, device_id: id, account_id: accountId };
  }

  function authenticate(req, res) {
    if (req.headers["x-mental-protocol"] !== "1") {
      fail(res, 426, "upgrade_required", "Unsupported protocol version.");
      return null;
    }
    if (state.forceStatus) {
      const codes = { 401: "unauthorized", 402: "pro_required", 426: "upgrade_required", 429: "rate_limited", 500: "internal" };
      fail(res, state.forceStatus, codes[state.forceStatus]);
      return null;
    }
    const m = /^Bearer (mtl_dev_[A-Za-z0-9]{32})$/.exec(req.headers.authorization || "");
    const hash = m ? sha256(m[1]) : null;
    const dev = hash ? state.devices.get(hash) : null;
    if (!dev || dev.revokedAt) {
      const retired = hash ? state.history.get(hash) : null;
      if (dev?.clonedAt) fail(res, 401, "device_cloned", "This device's credentials were copied and it was signed out.");
      else if (retired && !retired.dev.revokedAt && Date.now() - retired.retiredAt < state.retiredGraceMs) fail(res, 401, "token_rotated", "This token was just replaced.");
      else if (retired && !retired.dev.revokedAt) {
        const d = retired.dev;
        d.clonedAt = d.revokedAt = Date.now();
        state.notices.push({ accountId: d.accountId, kind: "device.cloned", deviceId: d.id });
        fail(res, 401, "device_cloned", "This device's credentials were copied and it was signed out.");
      } else if (retired?.dev.clonedAt) fail(res, 401, "device_cloned", "This device's credentials were copied and it was signed out.");
      else fail(res, 401, "unauthorized", "Invalid or revoked token.");
      return null;
    }
    // First use of the rotated token retires the previous one.
    if (hash === dev.tokenHash && dev.prevHash) {
      state.history.set(dev.prevHash, { dev, retiredAt: Date.now() });
      state.devices.delete(dev.prevHash);
      dev.prevHash = null;
    }
    dev.presentedHash = hash;
    return dev;
  }

  function spaceAccess(dev, projectId, res, write = false) {
    const codes = { 401: "unauthorized", 402: "pro_required", 426: "upgrade_required", 429: "rate_limited", 500: "internal" };
    if (state.forceSpaceStatus) {
      fail(res, state.forceSpaceStatus, codes[state.forceSpaceStatus]);
      return null;
    }
    const p = state.projects.get(projectId);
    const member = state.members.get(projectId)?.has(dev.accountId);
    if (!p || (p.ownerId !== dev.accountId && !member)) {
      fail(res, 403, "forbidden");
      return null;
    }
    if (!state.proAccounts.has(p.ownerId)) {
      const graceUntil = state.graceAccounts.get(p.ownerId);
      if (graceUntil && graceUntil > Date.now()) {
        if (!write) return p;
        respond(res, 402, { ok: false, error: { code: "pro_lapsed", message: "Pro has ended. This space is read-only until the grace period is over.", grace_until: graceUntil } });
        return null;
      }
      fail(res, 402, "pro_required", "The project owner has no active pro entitlement.");
      return null;
    }
    return p;
  }

  /** The team sync of a project's repository, and the caller's part in it. */
  function teamOf(p, accountId) {
    const team = p.origins.map((o) => state.teams.get(o)).find(Boolean) ?? null;
    const member = team?.members.get(accountId) ?? null;
    return { team, member, join: team?.on && member?.status === "joined" ? member.generation : null };
  }

  const isShared = (r) => Boolean(r && !r.deleted && r.visibility === "team" && r.shared_from && r.kind !== "status");

  /** The same rules as `SyncSpace.push` in the service, without its limits. */
  function applyChange(sp, dev, c, join) {
    const key = c?.key;
    const bad = { key, status: "rejected", code: "bad_request" };
    if (typeof key !== "string" || key.length < 1 || key.length > 512) return bad;
    if (!["hop", "decision", "attention", "note", "status"].includes(c.kind)) return bad;
    if (!["team", "private"].includes(c.visibility)) return bad;
    const deleted = c.deleted === true;
    if (deleted ? c.hash !== "-" : typeof c.body !== "string" || Buffer.byteLength(c.body) > 1048576 || sha256(c.body) !== c.hash) return bad;
    if (c.replaces !== undefined && (!Array.isArray(c.replaces) || c.replaces.length > 50)) return bad;
    const k = `${dev.accountId}|${key}`;
    const cur = sp.records.get(k);
    const replaced = deleted ? [] : (c.replaces ?? []).filter((x) => x !== key).map((x) => sp.records.get(`${dev.accountId}|${x}`)).filter(Boolean);
    const now = (r) => ({ visibility: r.visibility, shared_from: r.shared_from });
    if (cur && !replaced.some((r) => r.shared_from) && cur.hash === c.hash && cur.deleted === deleted && cur.visibility === c.visibility) return { key, status: "ok", seq: cur.seq, ...now(cur) };
    if (!cur && state.quota !== null && sp.records.size >= state.quota) return { key, status: "rejected", code: "quota_exceeded" };
    const curBase = cur ? (cur.deleted ? "-" : cur.hash) : null;
    const unseen = cur && !cur.deleted && cur.shared_from && cur.visibility === "private" && c.visibility === "team" && c.base_seq !== cur.seq;
    if (unseen || (c.base ?? null) !== curBase) {
      // The real space answers a null hash when it holds no row, for example after the 30-day tombstone purge.
      return { key, status: "conflict", server: cur ? { hash: cur.hash, body: cur.body, deleted: cur.deleted, seq: cur.seq, ...now(cur) } : { hash: null, body: null, deleted: false, seq: 0, visibility: null, shared_from: null } };
    }
    const visibility = replaced.some((r) => r.shared_from && r.visibility === "private") ? "private" : c.visibility;
    const before = replaced.map((r) => r.shared_from).filter((f) => f !== 0);
    const shared_from =
      before.length > 0 ? before.reduce((a, b) => (a === null || b === null ? null : Math.min(a, b)))
      : cur && !cur.deleted ? cur.shared_from
      : replaced.length === 0 && (c.join ?? null) === join ? join
      : null;
    sp.lastSeq += 1;
    const next = {
      author_id: dev.accountId, key, kind: c.kind, visibility, shared_from, hash: c.hash,
      body: deleted ? null : c.body, deleted, seq: sp.lastSeq, device_id: dev.id, updated_at: Date.now(),
    };
    sp.records.set(k, next);
    if (isShared(next) || isShared(cur)) sp.outbox.set(key, !isShared(next));
    for (const old of replaced) {
      if (!old.shared_from || old.deleted) continue;
      if (isShared(old)) sp.outbox.set(old.key, true);
      sp.lastSeq += 1;
      Object.assign(old, { shared_from: 0, seq: sp.lastSeq });
    }
    return { key, status: "ok", seq: next.seq, ...now(next) };
  }

  /** What the alarm of the person's own space does: brings copies and withdrawals to the team space. */
  function deliver(p, accountId) {
    const { team, member } = teamOf(p, accountId);
    const sp = space(p.id);
    if (!team || state.holdCopies) return;
    for (const [key, withdraw] of sp.outbox) {
      const mine = sp.records.get(`${accountId}|${key}`);
      if (!withdraw && team.paused) continue;
      sp.outbox.delete(key);
      if (!withdraw && !(team.on && member?.status === "joined" && mine.shared_from === member.generation)) continue;
      putTeam(team, accountId, withdraw ? { key, kind: mine.kind, deleted: true } : mine);
    }
  }

  function putTeam(team, author_id, { key, kind, hash, body, deleted = false, visibility = "team", device_id = "" }) {
    const k = `${author_id}|${key}`;
    if (deleted && !team.space.has(k)) return;
    team.lastSeq += 1;
    team.space.set(k, { author_id, key, kind, visibility, hash: deleted ? "-" : (hash ?? sha256(body)), body: deleted ? null : body, deleted, seq: team.lastSeq, device_id, updated_at: Date.now() });
  }

  /** The `team` part of an answer to `changes`, as `teamPart` in the service gives it. */
  function teamPart(p, accountId, cursor, ownMore, noRoom = false) {
    const { team, member, join } = teamOf(p, accountId);
    if (cursor === null || !team) return null;
    const sp = space(p.id);
    const waiting = { copies: [...sp.outbox.values()].filter((w) => !w).length, withdrawals: [...sp.outbox.values()].filter(Boolean).length, reason: sp.outbox.size ? (team.paused?.reason ?? "retrying") : null };
    const about = { repository: team.name, repository_id: team.id, join };
    const why = !team.on ? "off" : member?.status === "removed" ? "removed" : member?.status !== "joined" ? "not_joined" : null;
    if (why) return { ...about, state: "none", reason: why, message: `refused: ${why}` };
    if (team.paused) return { ...about, state: "paused", message: `stopped: ${team.paused.reason}`, ...team.paused, waiting };
    if (ownMore || noRoom) return { ...about, state: "on", cursor, reset: false, more: true, changes: [], people: [], waiting };
    const [, gen, seq] = /^(\d+)\.(\d+)$/.exec(cursor) ?? [];
    const reset = Number(gen) !== team.spaceGeneration || (Number(seq) > 0 && Number(seq) < team.purgedSeq);
    const since = reset ? 0 : Number(seq);
    const all = [...team.space.values()].filter((r) => r.seq > since && r.author_id !== accountId).sort((a, b) => a.seq - b.seq);
    const changes = all.slice(0, state.teamPageLimit);
    const more = all.length > changes.length;
    const people = [...new Set(changes.map((c) => c.author_id))].flatMap((id) => (team.members.has(id) ? [{ id, name: team.members.get(id).handle }] : []));
    return { ...about, state: "on", cursor: `${team.spaceGeneration}.${more ? changes.at(-1).seq : team.lastSeq}`, reset, more, changes, people, waiting };
  }

  const cookieAccount = (req) => {
    const m = /(?:^|;\s*)__Host-mtl_ses=([^;]+)/.exec(req.headers.cookie || "");
    return m ? state.sessions.get(m[1]) ?? null : null;
  };
  const findCode = (userCodeRaw) => {
    const wanted = String(userCodeRaw || "").toUpperCase().replace(/[^A-Z]/g, "");
    return [...state.codes.values()].find((c) => c.userCode.replace("-", "") === wanted);
  };
  async function route(req, res, url, body) {
    const path = url.pathname;
    const method = req.method;

    // The dashboard approval, as the browser makes it: a session cookie, no device token.
    if (method === "POST" && path === "/v1/dash/device/approve") {
      const accountId = cookieAccount(req);
      if (!accountId) return fail(res, 401, "unauthorized");
      const code = findCode(body?.user_code);
      if (!code) return fail(res, 404, "not_found");
      if (code.status !== "pending") return fail(res, 409, "conflict");
      code.status = "approved";
      code.accountId = accountId;
      return respond(res, 200, { ok: true });
    }

    if (req.headers["x-mental-protocol"] !== "1") return fail(res, 426, "upgrade_required", "Unsupported protocol version.");

    if (method === "POST" && path === "/v1/device/code") {
      if (typeof body?.name !== "string" || typeof body?.platform !== "string") return fail(res, 400, "bad_request");
      const device_code = `mtl_dvc_${rand(32)}`;
      const user_code = `${rand(4, USER_CODE_ALPHABET)}-${rand(4, USER_CODE_ALPHABET)}`;
      state.codes.set(device_code, {
        userCode: user_code, status: "pending", name: body.name, polls: 0, accountId: null,
        expiresAt: Date.now() + cfg.expiresIn * 1000,
      });
      return respond(res, 200, {
        ok: true, device_code, user_code, verification_uri: `http://${req.headers.host}/device`,
        expires_in: cfg.expiresIn, interval: cfg.interval,
      });
    }

    if (method === "POST" && path === "/v1/device/token") {
      const code = state.codes.get(String(body?.device_code));
      if (!code || code.status === "used") return fail(res, 400, "expired_token");
      state.pollCount += 1;
      state.pollTimes.push(Date.now());
      code.polls += 1;
      if (Date.now() > code.expiresAt || (cfg.expireAfterPolls && code.polls >= cfg.expireAfterPolls)) return fail(res, 400, "expired_token");
      if (cfg.slowDownOnPolls.includes(code.polls)) return fail(res, 400, "slow_down");
      if (cfg.denyAfterPolls && code.polls >= cfg.denyAfterPolls) code.status = "denied";
      if (cfg.approveAfterPolls && code.polls >= cfg.approveAfterPolls && code.status === "pending") {
        code.status = "approved";
        code.accountId = "acc_default00000000000";
      }
      if (code.status === "denied") return fail(res, 400, "access_denied");
      if (code.status === "pending") return fail(res, 400, "authorization_pending");
      code.status = "used";
      return respond(res, 200, { ok: true, ...issueDevice(code.accountId, code.name) });
    }

    if (method === "POST" && path === "/v1/device/approve") {
      const dev = authenticate(req, res);
      if (!dev) return;
      const wanted = String(body?.user_code || "").toUpperCase().replace(/[^A-Z]/g, "");
      const code = [...state.codes.values()].find((c) => c.userCode.replace("-", "") === wanted);
      if (!code) return fail(res, 404, "not_found");
      if (code.status !== "pending") return fail(res, 409, "conflict");
      code.status = "approved";
      code.accountId = dev.accountId;
      return respond(res, 200, { ok: true });
    }

    const dev = authenticate(req, res);
    if (!dev) return;

    if (method === "GET" && path === "/v1/me") {
      const active = state.proAccounts.has(dev.accountId);
      const graceUntil = state.graceAccounts.get(dev.accountId) ?? null;
      const pro = { active, source: active ? "grant" : graceUntil ? "grant" : null, ends_at: graceUntil ? graceUntil - 14 * 86_400_000 : null, grace_until: !active && graceUntil && graceUntil > Date.now() ? graceUntil : null };
      const email = state.emails.get(dev.accountId);
      return respond(res, 200, { ok: true, account: { id: dev.accountId, ...(email ? { email } : {}) }, device: { id: dev.id, name: dev.name }, pro });
    }
    if (method === "POST" && path === "/v1/device/rotate") {
      const token = `mtl_dev_${rand(32)}`;
      const hash = sha256(token);
      if (dev.presentedHash === dev.tokenHash) {
        dev.prevHash = dev.tokenHash;
      } else {
        // Rotating with the still-valid previous token: the unused current token is retired, nobody is revoked.
        state.history.set(dev.tokenHash, { dev, retiredAt: Date.now() });
        state.devices.delete(dev.tokenHash);
      }
      dev.tokenHash = hash;
      state.devices.set(hash, dev);
      state.rotations += 1;
      state.onRotate?.({ deviceId: dev.id, token });
      if (state.rotateDelayMs) await new Promise((r) => setTimeout(r, state.rotateDelayMs));
      return respond(res, 200, { ok: true, token, device_id: dev.id, rotated_at: Date.now() });
    }
    if (method === "POST" && path === "/v1/devices/revoke-all") {
      for (const d of state.devices.values()) if (d.accountId === dev.accountId) d.revokedAt = Date.now();
      return respond(res, 200, { ok: true });
    }
    if (method === "DELETE" && path === "/v1/device") {
      dev.revokedAt = Date.now();
      return respond(res, 200, { ok: true });
    }
    if (method === "GET" && path === "/v1/projects") {
      const origin = url.searchParams.get("origin");
      const projects = [...state.projects.values()]
        .filter((p) => (p.ownerId === dev.accountId || state.members.get(p.id)?.has(dev.accountId)) && (!origin || p.origins.includes(origin)))
        .map(({ id, name, kind, ownerType }) => ({ id, name, kind, owner_type: ownerType }));
      return respond(res, 200, { ok: true, projects });
    }
    if (method === "POST" && path === "/v1/projects") {
      if (typeof body?.name !== "string" || !["repo", "personal"].includes(body?.kind)) return fail(res, 400, "bad_request");
      if (body.kind === "personal" && [...state.projects.values()].some((p) => p.ownerId === dev.accountId && p.kind === "personal")) {
        return fail(res, 409, "conflict");
      }
      const same = body.reuse && [...state.projects.values()].find((p) => p.ownerId === dev.accountId && p.kind === "repo" && p.origins.includes(body.origin));
      if (same) return respond(res, 200, { ok: true, project: { id: same.id, name: same.name, kind: same.kind }, existing: true });
      const id = `prj_${rand(20)}`;
      const p = { id, name: body.name, kind: body.kind, ownerType: "account", ownerId: dev.accountId, origins: body.origin ? [body.origin] : [] };
      state.projects.set(id, p);
      return respond(res, 200, { ok: true, project: { id, name: p.name, kind: p.kind, owner_type: "account" } });
    }

    const pic = /^\/v1\/projects\/([^/]+)\/icon$/.exec(path);
    if (method === "PUT" && pic) {
      const p = state.projects.get(pic[1]);
      if (p?.ownerId !== dev.accountId) return fail(res, 403, "forbidden");
      p.icon = body?.data ?? null;
      return respond(res, 200, { ok: true });
    }

    const m = /^\/v1\/spaces\/([^/]+)\/(push|changes|share|presence)$/.exec(path);
    if (m) {
      const projectId = decodeURIComponent(m[1]);
      const p = spaceAccess(dev, projectId, res, method === "POST");
      if (!p) return;
      const sp = space(projectId);
      const caller = { account_id: dev.accountId, device_id: dev.id, owner_type: p.ownerType };
      if (method === "POST" && m[2] === "push") {
        const changes = body?.changes;
        if (!Array.isArray(changes) || changes.length > 500) return fail(res, 400, "bad_request");
        const results = changes.map((c) => applyChange(sp, dev, c, teamOf(p, dev.accountId).join));
        deliver(p, dev.accountId);
        return respond(res, 200, { ok: true, results, last_seq: sp.lastSeq, ...caller });
      }
      if (method === "GET" && m[2] === "changes") {
        const since = Number(url.searchParams.get("since") ?? 0);
        const limit = Math.min(Number(url.searchParams.get("limit") ?? 500) || 500, 1000);
        if (state.changes500AboveLimit !== null && limit > state.changes500AboveLimit) return fail(res, 500, "internal");
        deliver(p, dev.accountId);
        const visible = [...sp.records.values()].filter((r) => r.seq > since && (r.author_id === dev.accountId || r.stranger)).sort((a, b) => a.seq - b.seq);
        const page = [];
        let bytes = 0;
        for (const r of visible.slice(0, limit)) {
          page.push(r);
          bytes += Buffer.byteLength(JSON.stringify(r));
          if (bytes >= state.changesByteBudget) break;
        }
        const more = visible.length > page.length;
        const team = teamPart(p, dev.accountId, url.searchParams.get("team_since"), more, state.fullOwnPages && page.length > 0);
        state.onChanges?.();
        return respond(res, 200, { ok: true, changes: page, last_seq: more ? page[page.length - 1].seq : sp.lastSeq, more, purged_seq: sp.purgedSeq ?? 0, ...(team ? { team } : {}), ...caller });
      }
      const { team, join } = teamOf(p, dev.accountId);
      if (method === "POST" && m[2] === "share") {
        if (join === null) return fail(res, 409, "team_not_joined", "You have not joined the team sync of this repository");
        const shared = [];
        const refused = [];
        for (const key of body.keys) {
          const rec = sp.records.get(`${dev.accountId}|${key}`);
          if (!rec || rec.deleted || rec.kind === "status") refused.push({ key, reason: "not_found" });
          else if (rec.visibility === "private") refused.push({ key, reason: "private" });
          else {
            shared.push(key);
            if (rec.shared_from === join) continue;
            sp.lastSeq += 1;
            Object.assign(rec, { shared_from: join, seq: sp.lastSeq });
            sp.outbox.set(key, false);
          }
        }
        deliver(p, dev.accountId);
        return respond(res, 200, { ok: true, shared, refused });
      }
      if (method === "POST" && m[2] === "presence") {
        if (join === null || team.paused) return fail(res, 403, `team_${team?.paused?.reason ?? "not_joined"}`);
        if (state.presenceStatus) return fail(res, state.presenceStatus, "internal", "presence is broken");
        if (typeof body?.body !== "string" || sha256(body.body) !== body.hash) return fail(res, 400, "bad_request");
        putTeam(team, dev.accountId, { key: `presence/${dev.id}`, kind: "presence", hash: body.hash, body: body.body, device_id: dev.id });
        return respond(res, 200, { ok: true });
      }
    }
    return fail(res, 404, "not_found");
  }

  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let body = null;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        body = null;
      }
      const url = new URL(req.url, "http://127.0.0.1");
      state.log.push({ method: req.method, path: url.pathname, query: url.search, headers: { ...req.headers }, raw, body });
      if (state.resetRequests > 0) {
        state.resetRequests -= 1;
        req.socket.destroy();
        return;
      }
      try {
        await route(req, res, url, body);
      } catch (err) {
        fail(res, 500, "internal", String(err));
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  return {
    url: `http://127.0.0.1:${port}`,
    state,
    issueDevice,
    /** A dashboard session for `accountId`; send it as the `__Host-mtl_ses` cookie. */
    createSession(accountId) {
      const token = `mtl_ses_${rand(32)}`;
      state.sessions.set(token, accountId);
      return token;
    },
    /** Turns team sync on for the repository with this git origin. Nobody has joined. */
    startTeam(origin, name = origin.split("/").slice(1).join("/")) {
      const team = { id: `repo_${rand(20)}`, name, on: true, paused: null, spaceGeneration: 1, lastSeq: 0, purgedSeq: 0, space: new Map(), members: new Map() };
      state.teams.set(origin, team);
      return team;
    },
    /** A person joins on the dashboard. Every join has a number of its own. */
    join(team, accountId, handle) {
      const m = team.members.get(accountId);
      team.members.set(accountId, { handle, status: "joined", generation: (m?.generation ?? 0) + 1 });
    },
    /** A person leaves, or an admin removes them. With `erase` the notes that they shared go. What they do now always goes. */
    leave(team, accountId, { status = "left", erase = false } = {}) {
      const m = team.members.get(accountId);
      Object.assign(m, { status, generation: m.generation + 1 });
      for (const r of [...team.space.values()]) if (r.author_id === accountId && !r.deleted && (erase || r.kind === "presence")) putTeam(team, accountId, { ...r, deleted: true });
    },
    /** Plants a note in the team space exactly as given, as a misbehaving server would. */
    injectPeer: (team, { author_id, ...rec }) => {
      if (rec.deleted) team.space.set(`${author_id}|${rec.key}`, { key: rec.key });
      putTeam(team, author_id, rec);
      if (rec.hash) team.space.get(`${author_id}|${rec.key}`).hash = rec.hash;
    },
    /** What the others can read of a team space: key to record. */
    teamNotes: (team, accountId) => Object.fromEntries([...team.space.values()].filter((r) => !r.deleted && (!accountId || r.author_id === accountId)).map((r) => [r.key, r])),
    /**
     * Plants a record in a person's own space exactly as given, as a misbehaving server would. `hash` defaults to the
     * body's hash and `visibility` to `team`; `author_id` can be anything.
     */
    inject(projectId, { author_id, key, kind, body = null, hash, visibility = "team", shared_from = null, deleted = false }) {
      const sp = space(projectId);
      sp.lastSeq += 1;
      sp.records.set(`${author_id}|${key}`, {
        author_id, key, kind, visibility, shared_from, hash: hash ?? (deleted ? "-" : sha256(body)), body: deleted ? null : body, deleted,
        seq: sp.lastSeq, device_id: "dev_injected", updated_at: Date.now(), stranger: true,
      });
      return sp.lastSeq;
    },
    /** Live record keys of one author in a project. */
    liveKeys: (projectId, accountId) => [...space(projectId).records.values()].filter((r) => r.author_id === accountId && !r.deleted).map((r) => r.key).sort(),
    /** Requests matching `method` and a path prefix. */
    requests: (method, prefix = "") => state.log.filter((r) => r.method === method && r.path.startsWith(prefix)),
    /** True when any request body or URL ever contained `needle`. */
    sawText: (needle) => state.log.some((r) => r.raw.includes(needle) || r.path.includes(needle) || r.query.includes(needle)),
    /** Number of stored hop records for a project. */
    recordCount: (projectId) => space(projectId).records.size,
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); }),
  };
}

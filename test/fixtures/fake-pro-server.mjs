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
 *   ticketApproveAfterPolls?: number | null,
 * }} [opts] Device-flow behavior. `approveAfterPolls: N` approves on the Nth token poll.
 * `ticketApproveAfterPolls: N` approves a join-ticket code as the ticket's own account on the Nth
 * poll (the invited person clicking Approve); `null` leaves it to a test calling the dashboard route.
 */
export async function startFakeProServer(opts = {}) {
  const cfg = { interval: 1, expiresIn: 600, approveAfterPolls: 2, slowDownOnPolls: [], denyAfterPolls: null, expireAfterPolls: null, ticketApproveAfterPolls: null, ...opts };
  const state = {
    /** Destroys the socket of this many next requests without an answer (a dropped keep-alive). */
    resetRequests: 0,
    /** @type {null | 401 | 402 | 426 | 429 | 500} Forces this status on every authenticated route. */
    forceStatus: null,
    /** `GET /v1/projects/:id` answers this status (for example 404) for every project. */
    forceProjectStatus: /** @type {number | null} */ (null),
    /** Same, but only for /v1/spaces routes. */
    forceSpaceStatus: null,
    /** A misbehaving server: `changes` returns other members' private records too. */
    leakPrivate: false,
    /** Max records per space; a push of a new key beyond it is rejected with `quota_exceeded`. */
    quota: /** @type {number | null} */ (null),
    /** `changes` answers 500 whenever `limit` is above this value. */
    changes500AboveLimit: /** @type {number | null} */ (null),
    /** A `changes` page ends early once its rows reach this many bytes (server budget is 4 MiB). */
    changesByteBudget: 4 * 1024 * 1024,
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
    /** Team projects: `{ handle, role, status: 'active' | 'removed' }` per account. */
    memberInfo: /** @type {Map<string, Map<string, { handle: string, role: string, status: string }>>} */ (new Map()),
    /** Teams whose projects have an active Pro entitlement. */
    proTeams: new Set(),
    /** Join tickets by raw value. */
    tickets: /** @type {Map<string, { accountId: string, projectId: string, expiresAt: number, used: boolean }>} */ (new Map()),
    /** Dashboard sessions: cookie value → account id. */
    sessions: /** @type {Map<string, string>} */ (new Map()),
    pollCount: 0,
    /** Milliseconds timestamp of each token poll. */
    pollTimes: /** @type {number[]} */ ([]),
    log: /** @type {Array<{ method: string, path: string, query: string, headers: Record<string, string>, raw: string, body: any }>} */ ([]),
  };

  const respond = (res, status, body) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const fail = (res, status, code, message = code) => respond(res, status, { ok: false, error: { code, message } });
  const space = (projectId) => {
    let s = state.spaces.get(projectId);
    if (!s) state.spaces.set(projectId, (s = { lastSeq: 0, purgedSeq: 0, records: new Map(), retractions: new Map() }));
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
    if (p?.ownerType === "team") {
      const m = state.memberInfo.get(projectId)?.get(dev.accountId);
      if (m?.status === "removed") {
        respond(res, 403, { ok: false, error: { code: "forbidden", message: "You were removed from this project.", purge: true } });
        return null;
      }
      if (m?.status !== "active") {
        fail(res, 403, "forbidden");
        return null;
      }
      if (!state.proTeams.has(p.teamId)) {
        fail(res, 402, "pro_required", "The team has no active pro entitlement.");
        return null;
      }
      return p;
    }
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

  function applyChange(sp, dev, c) {
    const key = c?.key;
    const bad = { key, status: "rejected", code: "bad_request" };
    if (typeof key !== "string" || key.length < 1 || key.length > 512) return bad;
    if (!["hop", "decision", "attention", "note", "status", "presence"].includes(c.kind)) return bad;
    if (!["team", "private"].includes(c.visibility)) return bad;
    const deleted = c.deleted === true;
    if (deleted ? c.hash !== "-" : typeof c.body !== "string" || Buffer.byteLength(c.body) > 1048576 || sha256(c.body) !== c.hash) return bad;
    const k = `${dev.accountId}|${key}`;
    const cur = sp.records.get(k);
    if (cur && cur.hash === c.hash && cur.deleted === deleted && cur.visibility === c.visibility) return { key, status: "ok", seq: cur.seq };
    if (!cur && state.quota !== null && sp.records.size >= state.quota) return { key, status: "rejected", code: "quota_exceeded" };
    const curBase = cur ? (cur.deleted ? "-" : cur.hash) : null;
    if ((c.base ?? null) !== curBase) {
      // The real space answers a null hash when it holds no row, for example after the 30-day tombstone purge.
      return { key, status: "conflict", server: cur ? { hash: cur.hash, body: cur.body, deleted: cur.deleted, seq: cur.seq, visibility: cur.visibility } : { hash: null, body: null, deleted: false, seq: 0, visibility: null } };
    }
    sp.lastSeq += 1;
    // Like the real space: a record that was team and is now private leaves a body-less retraction
    // for everyone but its author; a flip back to team removes it.
    if (c.visibility === "private" && cur?.visibility === "team") {
      sp.retractions.set(k, { author_id: dev.accountId, key, kind: c.kind, visibility: "team", hash: "-", body: null, deleted: true, seq: sp.lastSeq, device_id: dev.id, updated_at: 0 });
    } else if (c.visibility === "team") {
      sp.retractions.delete(k);
    }
    sp.records.set(k, {
      author_id: dev.accountId, key, kind: c.kind, visibility: c.visibility, hash: c.hash,
      body: deleted ? null : c.body, deleted, seq: sp.lastSeq, device_id: dev.id, updated_at: Date.now(),
    });
    return { key, status: "ok", seq: sp.lastSeq };
  }

  const cookieAccount = (req) => {
    const m = /(?:^|;\s*)__Host-mtl_ses=([^;]+)/.exec(req.headers.cookie || "");
    return m ? state.sessions.get(m[1]) ?? null : null;
  };
  const findCode = (userCodeRaw) => {
    const wanted = String(userCodeRaw || "").toUpperCase().replace(/[^A-Z]/g, "");
    return [...state.codes.values()].find((c) => c.userCode.replace("-", "") === wanted);
  };
  const projectView = (p) => ({ id: p.id, name: p.name, origins: [...p.origins] });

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
      if (code.ticket && code.ticket.accountId !== accountId) return fail(res, 403, "forbidden", "This code belongs to a join ticket for another account.");
      code.status = "approved";
      code.accountId = accountId;
      return respond(res, 200, { ok: true });
    }

    if (req.headers["x-mental-protocol"] !== "1") return fail(res, 426, "upgrade_required", "Unsupported protocol version.");

    if (method === "POST" && path === "/v1/join/start") {
      const t = state.tickets.get(String(body?.join_ticket));
      if (typeof body?.name !== "string" || typeof body?.platform !== "string") return fail(res, 400, "bad_request");
      if (!t) return fail(res, 404, "not_found");
      if (t.used || Date.now() > t.expiresAt) return fail(res, 410, "gone", "This join ticket is expired or already used.");
      const device_code = `mtl_dvc_${rand(32)}`;
      const user_code = `${rand(4, USER_CODE_ALPHABET)}-${rand(4, USER_CODE_ALPHABET)}`;
      state.codes.set(device_code, {
        userCode: user_code, status: "pending", name: body.name, polls: 0, accountId: null, ticket: t,
        expiresAt: Date.now() + cfg.expiresIn * 1000,
      });
      return respond(res, 200, {
        ok: true, device_code, user_code, verification_uri: `http://${req.headers.host}/device`,
        expires_in: cfg.expiresIn, interval: cfg.interval, project: projectView(state.projects.get(t.projectId)),
      });
    }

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
      if (code.ticket) {
        if (cfg.ticketApproveAfterPolls && code.polls >= cfg.ticketApproveAfterPolls && code.status === "pending") {
          code.status = "approved";
          code.accountId = code.ticket.accountId;
        }
      } else if (cfg.approveAfterPolls && code.polls >= cfg.approveAfterPolls && code.status === "pending") {
        code.status = "approved";
        code.accountId = "acc_default00000000000";
      }
      if (code.status === "denied") return fail(res, 400, "access_denied");
      if (code.status === "pending") return fail(res, 400, "authorization_pending");
      if (code.ticket) {
        if (code.ticket.used) return fail(res, 400, "expired_token");
        code.ticket.used = true;
      }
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
        .filter((p) => (p.ownerType === "team" ? state.memberInfo.get(p.id)?.get(dev.accountId)?.status === "active" : p.ownerId === dev.accountId || state.members.get(p.id)?.has(dev.accountId)) && (!origin || p.origins.includes(origin)))
        .map(({ id, name, kind, ownerType }) => ({ id, name, kind, owner_type: ownerType }));
      return respond(res, 200, { ok: true, projects });
    }
    if (method === "POST" && path === "/v1/projects") {
      if (typeof body?.name !== "string" || !["repo", "personal"].includes(body?.kind)) return fail(res, 400, "bad_request");
      if (body.kind === "personal" && [...state.projects.values()].some((p) => p.ownerId === dev.accountId && p.kind === "personal")) {
        return fail(res, 409, "conflict");
      }
      const id = `prj_${rand(20)}`;
      const p = { id, name: body.name, kind: body.kind, ownerType: "account", ownerId: dev.accountId, origins: body.origin ? [body.origin] : [] };
      state.projects.set(id, p);
      return respond(res, 200, { ok: true, project: { id, name: p.name, kind: p.kind, owner_type: "account" } });
    }

    if (method === "POST" && path === "/v1/join/redeem") {
      const t = state.tickets.get(String(body?.join_ticket));
      // The real server answers 403 for an unknown ticket and for another account's, 410 once used or expired.
      if (!t || t.accountId !== dev.accountId) return fail(res, 403, "forbidden", "This join ticket is unknown or for another account.");
      if (t.used || Date.now() > t.expiresAt) return fail(res, 410, "gone", "This join ticket is expired or already used.");
      t.used = true;
      return respond(res, 200, { ok: true, project: projectView(state.projects.get(t.projectId)) });
    }

    const one = /^\/v1\/projects\/([^/]+)$/.exec(path);
    if (method === "GET" && one) {
      if (state.forceProjectStatus) return fail(res, state.forceProjectStatus, state.forceProjectStatus === 404 ? "not_found" : "internal");
      const p = state.projects.get(decodeURIComponent(one[1]));
      if (!p) return fail(res, 403, "forbidden");
      let members;
      if (p.ownerType === "team") {
        const infos = state.memberInfo.get(p.id) ?? new Map();
        const me = infos.get(dev.accountId);
        if (me?.status === "removed") return respond(res, 403, { ok: false, error: { code: "forbidden", message: "You were removed from this project.", purge: true } });
        if (me?.status !== "active") return fail(res, 403, "forbidden");
        members = [...infos].filter(([, m]) => m.status === "active").map(([account_id, m]) => ({ account_id, handle: m.handle, role: m.role }));
      } else {
        if (p.ownerId !== dev.accountId && !state.members.get(p.id)?.has(dev.accountId)) return fail(res, 403, "forbidden");
        members = []; // the real server lists members of team projects only
      }
      return respond(res, 200, { ok: true, project: { ...projectView(p), kind: p.kind, owner_type: p.ownerType }, members });
    }

    const m = /^\/v1\/spaces\/([^/]+)\/(push|changes)$/.exec(path);
    if (m) {
      const projectId = decodeURIComponent(m[1]);
      const p = spaceAccess(dev, projectId, res, method === "POST" && m[2] === "push");
      if (!p) return;
      const sp = space(projectId);
      const caller = { account_id: dev.accountId, device_id: dev.id, owner_type: p.ownerType };
      if (method === "POST" && m[2] === "push") {
        const changes = body?.changes;
        if (!Array.isArray(changes) || changes.length > 500) return fail(res, 400, "bad_request");
        const results = changes.map((c) => applyChange(sp, dev, c));
        return respond(res, 200, { ok: true, results, last_seq: sp.lastSeq, ...caller });
      }
      if (method === "GET" && m[2] === "changes") {
        const since = Number(url.searchParams.get("since") ?? 0);
        const limit = Math.min(Number(url.searchParams.get("limit") ?? 500) || 500, 1000);
        if (state.changes500AboveLimit !== null && limit > state.changes500AboveLimit) return fail(res, 500, "internal");
        const visible = [
          ...[...sp.records.values()].filter((r) => r.seq > since && (state.leakPrivate || r.visibility === "team" || r.author_id === dev.accountId)),
          ...[...sp.retractions.values()].filter((r) => r.seq > since && r.author_id !== dev.accountId),
        ].sort((a, b) => a.seq - b.seq);
        const page = [];
        let bytes = 0;
        for (const r of visible.slice(0, limit)) {
          page.push(r);
          bytes += Buffer.byteLength(JSON.stringify(r));
          if (bytes >= state.changesByteBudget) break;
        }
        return respond(res, 200, { ok: true, changes: page, last_seq: visible.length > page.length ? page[page.length - 1].seq : sp.lastSeq, more: visible.length > page.length, purged_seq: sp.purgedSeq ?? 0, ...caller });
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
    /** Creates a team-owned project with its owner as an active maintainer. Returns the project id. */
    createTeamProject({ name = "Team project", origins = [], ownerAccountId, ownerHandle = "owner", teamId = `team_${rand(20)}` }) {
      const id = `prj_${rand(20)}`;
      state.projects.set(id, { id, name, kind: "repo", ownerType: "team", ownerId: teamId, teamId, origins: [...origins] });
      state.proTeams.add(teamId);
      state.memberInfo.set(id, new Map([[ownerAccountId, { handle: ownerHandle, role: "maintainer", status: "active" }]]));
      return id;
    },
    /**
     * What the dashboard's "Move to a team" does (`POST /v1/dash/projects/:id/move`): the account
     * project keeps its id, origins and records, becomes a team project with its owner as the only
     * member (maintainer), and everything already in its space turns private.
     */
    moveProjectToTeam(projectId, { teamId = `team_${rand(20)}`, ownerHandle = "owner" } = {}) {
      const p = state.projects.get(projectId);
      const ownerAccountId = p.ownerId;
      p.ownerType = "team";
      p.ownerId = teamId;
      p.teamId = teamId;
      state.proTeams.add(teamId);
      state.memberInfo.set(projectId, new Map([[ownerAccountId, { handle: ownerHandle, role: "maintainer", status: "active" }]]));
      const sp = state.spaces.get(projectId);
      for (const r of sp?.records.values() ?? []) {
        if (r.visibility === "team") {
          r.visibility = "private";
          sp.lastSeq += 1;
          r.seq = sp.lastSeq;
        }
      }
      return teamId;
    },
    /** Admits (or re-admits) a member of a team project. */
    addMember(projectId, accountId, handle, role = "member") {
      state.memberInfo.get(projectId).set(accountId, { handle, role, status: "active" });
    },
    /** What the dashboard's "Remove" does: the member's next space request answers 403 with `purge`. */
    removeMember(projectId, accountId) {
      state.memberInfo.get(projectId).get(accountId).status = "removed";
    },
    /** A join ticket for `accountId`, as the accept step would hand out. Returns the raw ticket. */
    createJoinTicket({ accountId, projectId, ttlMs = 30 * 60_000 }) {
      const ticket = `mtl_join_${rand(32)}`;
      state.tickets.set(ticket, { accountId, projectId, expiresAt: Date.now() + ttlMs, used: false });
      return ticket;
    },
    /**
     * Plants a record exactly as given, as a misbehaving server would. `hash` defaults to the body's
     * hash and `visibility` to `team`; `author_id` can be anything.
     */
    inject(projectId, { author_id, key, kind, body = null, hash, visibility = "team", deleted = false }) {
      const sp = space(projectId);
      sp.lastSeq += 1;
      sp.records.set(`${author_id}|${key}`, {
        author_id, key, kind, visibility, hash: hash ?? (deleted ? "-" : sha256(body)), body: deleted ? null : body, deleted,
        seq: sp.lastSeq, device_id: "dev_injected", updated_at: Date.now(),
      });
      return sp.lastSeq;
    },
    /**
     * Simulates the server's account merge (Appendix F9): `fromId`'s devices, projects and memberships
     * become `intoId`'s (tokens stay valid), and every space rewrites `fromId`'s records as `intoId`'s
     * with the service's key rules: a key `intoId` lacks moves; the same hash is dropped; a different
     * hash moves to `<name>.merged-<6 of the id>.md` (status and presence are dropped); the old team
     * rows become tombstones with new seqs and the private ones vanish.
     */
    merge(fromId, intoId) {
      const suffix = fromId.replace(/^acc_/, "").slice(0, 6);
      for (const d of state.devices.values()) if (d.accountId === fromId) d.accountId = intoId;
      for (const p of state.projects.values()) {
        if (p.ownerType === "account" && p.ownerId === fromId) {
          const clash = p.kind === "personal" && [...state.projects.values()].some((q) => q !== p && q.ownerType === "account" && q.ownerId === intoId && q.kind === "personal");
          if (clash) {
            p.kind = "repo";
            p.name = `${p.name.slice(0, 88)} (merged)`;
          }
          p.ownerId = intoId;
        }
      }
      for (const set of state.members.values()) if (set.delete(fromId)) set.add(intoId);
      for (const info of state.memberInfo.values()) {
        const b = info.get(fromId);
        if (!b) continue;
        info.delete(fromId);
        const a = info.get(intoId);
        if (!a || (a.status !== "active" && b.status === "active")) info.set(intoId, b);
        else if (a.status === "active" && b.status === "active" && b.role === "maintainer") a.role = "maintainer";
      }
      if (state.proAccounts.has(fromId)) state.proAccounts.add(intoId);
      for (const [cookie, id] of state.sessions) if (id === fromId) state.sessions.delete(cookie);
      const email = state.emails.get(fromId);
      if (email) state.emails.delete(fromId);
      for (const sp of state.spaces.values()) {
        const mine = [...sp.records.values()].filter((r) => r.author_id === fromId && !r.deleted).sort((x, y) => x.seq - y.seq);
        for (const r of mine) {
          const held = sp.records.get(`${intoId}|${r.key}`);
          let target = r.key;
          if (held && !held.deleted) {
            if (held.hash === r.hash || r.kind === "status" || r.kind === "presence") target = null;
            else {
              const base = r.key.replace(/\.md$/, "");
              for (let n = 1; ; n += 1) {
                const candidate = `${base}.merged-${suffix}${n > 1 ? `-${n}` : ""}.md`;
                const there = sp.records.get(`${intoId}|${candidate}`);
                if (there && !there.deleted && there.hash === r.hash) {
                  target = null;
                  break;
                }
                if (!there || there.deleted) {
                  target = candidate;
                  break;
                }
              }
            }
          }
          if (target !== null) {
            sp.lastSeq += 1;
            sp.records.set(`${intoId}|${target}`, { ...r, author_id: intoId, key: target, seq: sp.lastSeq, deleted: false });
            if (r.visibility === "team") sp.retractions.delete(`${intoId}|${target}`);
          }
          if (r.visibility === "team") {
            sp.lastSeq += 1;
            sp.records.set(`${fromId}|${r.key}`, { ...r, deleted: true, body: null, hash: "-", seq: sp.lastSeq });
          } else sp.records.delete(`${fromId}|${r.key}`);
        }
      }
      state.accounts.delete(fromId);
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

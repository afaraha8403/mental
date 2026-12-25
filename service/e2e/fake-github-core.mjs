/**
 * An in-memory fake of the parts of github.com and api.github.com that Mental Pro uses: the GitHub App
 * user web flow (authorize, code exchange with PKCE S256, refresh rotation) and the user, emails and
 * repository endpoints. It uses only Web APIs, so the vitest Worker tests and the Node e2e server share it.
 *
 * It copies GitHub's behaviour where Mental depends on it: token errors are HTTP 200 with an `error`
 * field, codes and refresh tokens work once, a refresh ends the old access token, and API calls without a User-Agent are refused.
 */

const enc = new TextEncoder();

function b64url(buffer) {
  let bin = "";
  for (const b of new Uint8Array(buffer)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const rand = (prefix) => prefix + crypto.randomUUID().replace(/-/g, "");
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const PERMISSION_RANK = { none: 0, read: 1, triage: 2, write: 3, maintain: 4, admin: 5 };

/**
 * Creates a fake GitHub.
 *
 * @param {{ webBase: string, apiBase: string, clientId: string, clientSecret: string, callbackUrl: string }} o
 */
export function createFakeGitHub(o) {
  // Random start, so users from separate fakes never share an id in one database.
  let nextId = 1_000_000 + Math.floor(Math.random() * 1_000_000_000);
  const users = new Map();
  const repos = new Map();
  const installs = new Set();
  const permissions = new Map();
  const codes = new Map();
  const access = new Map();
  const refresh = new Map();
  const issued = [];
  const requests = [];
  const failures = [];
  const holds = [];
  let autoLogin = null;
  let accessTtl = 28_800;

  function mint(userId) {
    const a = rand("ghu_");
    const r = rand("ghr_");
    issued.push(a, r);
    access.set(a, { userId, exp: Date.now() + accessTtl * 1000 });
    refresh.set(r, { userId, access: a });
    return { access_token: a, expires_in: accessTtl, refresh_token: r, refresh_token_expires_in: 15_811_200, token_type: "bearer", scope: "" };
  }

  function decide(params, login) {
    const to = new URL(params.get("redirect_uri"));
    to.searchParams.set("state", params.get("state") ?? "");
    const user = [...users.values()].find((u) => u.login === login);
    if (!user) {
      to.searchParams.set("error", "access_denied");
      to.searchParams.set("error_description", "The user has denied your application access.");
      return to.toString();
    }
    const code = rand("");
    codes.set(code, { userId: user.id, challenge: params.get("code_challenge"), redirect: params.get("redirect_uri"), exp: Date.now() + 600_000 });
    to.searchParams.set("code", code);
    return to.toString();
  }

  function authorizeError(params) {
    if (params.get("client_id") !== o.clientId) return "unknown client_id";
    if (params.get("redirect_uri") !== o.callbackUrl) return "redirect_uri mismatch";
    if (params.get("code_challenge_method") !== "S256" || !params.get("code_challenge")) return "PKCE S256 required";
    return null;
  }

  async function web(url, req) {
    if (url.pathname === "/login/oauth/authorize") {
      const problem = authorizeError(url.searchParams);
      if (problem) return new Response(problem, { status: 400 });
      if (autoLogin) return Response.redirect(decide(url.searchParams, autoLogin), 302);
      const hidden = [...url.searchParams].map(([k, v]) => `<input type="hidden" name="${escapeHtml(k)}" value="${escapeHtml(v)}">`).join("");
      const buttons = [...users.values()]
        .map((u) => `<button name="login" value="${escapeHtml(u.login)}">Authorize as ${escapeHtml(u.login)}</button>`)
        .join("");
      return new Response(
        `<!doctype html><title>Fake GitHub</title><h1>Authorize Mental</h1><form method="get" action="/login/oauth/authorize/decide">${hidden}${buttons}<button name="login" value="">Cancel</button></form>`,
        { headers: { "Content-Type": "text/html" } },
      );
    }
    if (url.pathname === "/login/oauth/authorize/decide") {
      const problem = authorizeError(url.searchParams);
      if (problem) return new Response(problem, { status: 400 });
      return Response.redirect(decide(url.searchParams, url.searchParams.get("login") ?? ""), 302);
    }
    if (url.pathname === "/login/oauth/access_token" && req.method === "POST") {
      const f = (req.headers.get("Content-Type") ?? "").includes("json") ? await req.json() : Object.fromEntries(await req.formData());
      if (f.client_id !== o.clientId || f.client_secret !== o.clientSecret) return json({ error: "incorrect_client_credentials" });
      if (f.grant_type === "refresh_token") {
        const r = refresh.get(f.refresh_token);
        if (!r) return json({ error: "bad_refresh_token" });
        // GitHub ends both old tokens at once.
        refresh.delete(f.refresh_token);
        access.delete(r.access);
        return json(mint(r.userId));
      }
      const c = codes.get(f.code);
      codes.delete(f.code);
      if (!c || c.exp < Date.now() || c.redirect !== f.redirect_uri) return json({ error: "bad_verification_code" });
      const digest = b64url(await crypto.subtle.digest("SHA-256", enc.encode(f.code_verifier ?? "")));
      if (digest !== c.challenge) return json({ error: "bad_verification_code" });
      return json(mint(c.userId));
    }
    return json({ message: "Not Found" }, 404);
  }

  function api(path, req) {
    if (!req.headers.get("User-Agent")) return json({ message: "Request forbidden by administrative rules." }, 403);
    const shown = /^\/users\/([^/]+)$/.exec(path)?.[1].toLowerCase();
    if (shown) {
      const found = [...users.values()].find((u) => u.login.toLowerCase() === shown);
      return found ? json({ id: found.id, login: found.login, type: "User" }) : json({ message: "Not Found" }, 404);
    }
    const bearer = /^Bearer (\S+)$/.exec(req.headers.get("Authorization") ?? "")?.[1];
    const t = bearer && access.get(bearer);
    if (!t || t.exp < Date.now()) return json({ message: "Bad credentials" }, 401);
    const user = users.get(t.userId);
    if (path === "/user") return json({ id: user.id, login: user.login, type: "User" });
    if (path === "/user/emails") return json(user.emails);
    const m = /^\/repos\/([^/]+)\/([^/]+)$/.exec(path);
    if (m) {
      const repo = repos.get(`${m[1]}/${m[2]}`.toLowerCase());
      const level = repo ? permissions.get(`${repo.full_name}|${user.login}`.toLowerCase()) ?? "none" : "none";
      const visible = repo && (installs.has(repo.owner.login.toLowerCase()) || !repo.private) && (!repo.private || PERMISSION_RANK[level] >= 1);
      if (!visible) return json({ message: "Not Found" }, 404);
      const rank = PERMISSION_RANK[level];
      return json({
        ...repo,
        permissions: { admin: rank >= 5, maintain: rank >= 4, push: rank >= 3, triage: rank >= 2, pull: rank >= 1 || !repo.private },
      });
    }
    return json({ message: "Not Found" }, 404);
  }

  /** Answers one request aimed at the web or API base. */
  async function handle(req) {
    const url = new URL(req.url);
    const apiBase = new URL(o.apiBase);
    const isApi = url.origin === apiBase.origin && url.pathname.startsWith(apiBase.pathname.replace(/\/$/, "") + "/");
    const path = isApi ? url.pathname.slice(apiBase.pathname.replace(/\/$/, "").length) : url.pathname;
    requests.push({ method: req.method, path, api: isApi });
    const failure = failures.findIndex((f) => path === f.path);
    if (failure >= 0) return new Response("unavailable", { status: failures.splice(failure, 1)[0].status });
    const response = await (isApi ? api(path, req) : web(url, req));
    const held = holds.findIndex((h) => path === h.path);
    if (held >= 0) {
      const [hold] = holds.splice(held, 1);
      hold.reached();
      await hold.released;
    }
    return response;
  }

  return {
    handle,
    requests,
    /** Adds a user; `emails` overrides the single primary address. */
    addUser({ login, email = `${login}@users.example`, verified = true, emails }) {
      const id = nextId++;
      users.set(id, { id, login, emails: emails ?? [{ email, primary: true, verified, visibility: "private" }] });
      return { id, login };
    },
    /** The user with this login, or undefined. */
    user: (login) => [...users.values()].find((u) => u.login === login),
    renameUser(id, login) {
      users.get(id).login = login;
    },
    setEmails(id, emails) {
      users.get(id).emails = emails;
    },
    /** Adds a repository; private by default and owned by an organization. */
    addRepo({ owner, name, ownerType = "Organization", private: isPrivate = true }) {
      const full = `${owner}/${name}`;
      const repo = { id: nextId++, name, full_name: full, private: isPrivate, owner: { id: nextId++, login: owner, type: ownerType } };
      repos.set(full.toLowerCase(), repo);
      return repo;
    },
    install(owner) {
      installs.add(owner.toLowerCase());
    },
    uninstall(owner) {
      installs.delete(owner.toLowerCase());
    },
    setPermission(fullName, login, level) {
      permissions.set(`${fullName}|${login}`.toLowerCase(), level);
    },
    /** Every later authorize request approves as this login at once, like an app the user already authorized. */
    autoApprove(login) {
      autoLogin = login;
    },
    /** Simulates the click on the consent page and returns the callback URL GitHub would redirect to. */
    approve(authorizeUrl, login) {
      const params = new URL(authorizeUrl).searchParams;
      const problem = authorizeError(params);
      if (problem) throw new Error(problem);
      return decide(params, login);
    },
    /** The next request to `path` (web path or API path without the base) fails with `status`. */
    failNext(path, status = 502) {
      failures.push({ path, status });
    },
    /** The next request to `path` is processed, but its answer waits for `release()`. `reached` resolves when it waits. */
    holdNext(path) {
      let reached, release;
      const reachedPromise = new Promise((resolve) => (reached = resolve));
      const released = new Promise((resolve) => (release = resolve));
      holds.push({ path, reached, released });
      return { reached: reachedPromise, release };
    },
    setAccessTtl(seconds) {
      accessTtl = seconds;
    },
    expireAccessTokens() {
      for (const t of access.values()) t.exp = 0;
    },
    /** Every access and refresh token this fake has issued, for leak checks. */
    tokens: () => [...issued],
  };
}

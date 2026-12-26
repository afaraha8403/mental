/**
 * An in-memory fake of the parts of github.com and api.github.com that Mental Pro uses: the GitHub App
 * user web flow (authorize, code exchange with PKCE S256, refresh rotation) and the user, emails,
 * installation and repository endpoints. It uses only Web APIs, so the vitest Worker tests and the Node e2e server share it.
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
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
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
  /** Installations by owner login in lower case. */
  const installs = new Map();
  const permissions = new Map();
  const codes = new Map();
  const access = new Map();
  const refresh = new Map();
  const issued = [];
  const requests = [];
  const failures = [];
  const holds = [];
  const ssoOwners = new Set();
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

  let outage = null;
  const levelOf = (repo, user) => permissions.get(`${repo.id}|${user.id}`) ?? "none";

  function shape(repo, user) {
    const rank = PERMISSION_RANK[levelOf(repo, user)];
    return { ...repo, permissions: { admin: rank >= 5, maintain: rank >= 4, push: rank >= 3, triage: rank >= 2, pull: rank >= 1 || !repo.private } };
  }

  const selected = (install, repo) => !install.only || install.only.includes(repo.name);
  const ssoRefusal = (owner) =>
    json({ message: "Resource protected by organization SAML enforcement." }, 403, {
      "X-GitHub-SSO": `required; url=${o.webBase}/orgs/${owner}/sso?authorization_request=fake`,
    });

  function paged(url, key, items) {
    const size = Math.min(Number(url.searchParams.get("per_page") ?? 30), 100);
    const page = Number(url.searchParams.get("page") ?? 1);
    return json({ total_count: items.length, [key]: items.slice((page - 1) * size, page * size) });
  }

  function api(url, path, req) {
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
    const mine = [...repos.values()].filter((r) => levelOf(r, user) !== "none");
    if (path === "/user/installations") {
      const seen = [...installs.values()].filter((i) => mine.some((r) => r.owner.id === i.account.id));
      return paged(url, "installations", seen);
    }
    const listed = /^\/user\/installations\/(\d+)\/repositories$/.exec(path);
    if (listed) {
      const install = [...installs.values()].find((i) => i.id === Number(listed[1]));
      if (!install) return json({ message: "Not Found" }, 404);
      if (ssoOwners.has(install.account.login.toLowerCase())) {
        return ssoRefusal(install.account.login);
      }
      // A suspended installation answers like any other.
      return paged(url, "repositories", mine.filter((r) => r.owner.id === install.account.id && selected(install, r)).map((r) => shape(r, user)));
    }
    const m = /^\/repos\/([^/]+)\/([^/]+)$/.exec(path);
    const byId = /^\/repositories\/(\d+)$/.exec(path);
    if (m || byId) {
      const repo = m ? repos.get(`${m[1]}/${m[2]}`.toLowerCase()) : [...repos.values()].find((r) => r.id === Number(byId[1]));
      const install = repo && installs.get(repo.owner.login.toLowerCase());
      const mineToo = install && !install.suspended_at && selected(install, repo) && levelOf(repo, user) !== "none";
      if (repo?.private && mineToo && ssoOwners.has(repo.owner.login.toLowerCase())) return ssoRefusal(repo.owner.login);
      const visible = repo && (mineToo || !repo.private);
      return visible ? json(shape(repo, user)) : json({ message: "Not Found" }, 404);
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
    if (isApi && outage) return new Response("{}", outage);
    const response = await (isApi ? api(url, path, req) : web(url, req));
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
      const known = [...repos.values()].find((r) => r.owner.login === owner)?.owner ?? installs.get(owner.toLowerCase())?.account;
      const repo = { id: nextId++, name, full_name: full, private: isPrivate, archived: false, owner: known ?? { id: nextId++, login: owner, type: ownerType } };
      repos.set(full.toLowerCase(), repo);
      return repo;
    },
    /** Installs the app on every repository of an owner that already has one. Returns the installation. */
    install(owner) {
      const { owner: account } = [...repos.values()].find((r) => r.owner.login === owner);
      const installation = { id: nextId++, account, repository_selection: "all", suspended_at: null };
      installs.set(owner.toLowerCase(), installation);
      return installation;
    },
    reinstall(owner) {
      installs.delete(owner.toLowerCase());
      this.install(owner);
    },
    moveToEnd(fullName) {
      const repo = repos.get(fullName.toLowerCase());
      repos.delete(fullName.toLowerCase());
      repos.set(fullName.toLowerCase(), repo);
    },
    selectRepos(owner, names) {
      Object.assign(installs.get(owner.toLowerCase()), { only: names, repository_selection: "selected" });
    },
    suspend(owner, on = true) {
      installs.get(owner.toLowerCase()).suspended_at = on ? new Date().toISOString() : null;
    },
    /** Whether the organization asks for a new single sign-on. */
    requireSso(owner, on = true) {
      if (on) ssoOwners.add(owner.toLowerCase());
      else ssoOwners.delete(owner.toLowerCase());
    },
    renameRepo(fullName, name) {
      const repo = repos.get(fullName.toLowerCase());
      repos.delete(fullName.toLowerCase());
      Object.assign(repo, { name, full_name: `${repo.owner.login}/${name}` });
      repos.set(repo.full_name.toLowerCase(), repo);
    },
    /** Moves a repository to another owner. Its id and the rights on it stay. */
    transferRepo(fullName, newOwner, ownerType = "Organization") {
      const repo = repos.get(fullName.toLowerCase());
      repos.delete(fullName.toLowerCase());
      const known = [...repos.values()].find((r) => r.owner.login === newOwner)?.owner;
      Object.assign(repo, { full_name: `${newOwner}/${repo.name}`, owner: known ?? { id: nextId++, login: newOwner, type: ownerType } });
      repos.set(repo.full_name.toLowerCase(), repo);
    },
    uninstall(owner) {
      installs.delete(owner.toLowerCase());
    },
    setPermission(fullName, login, level) {
      const user = [...users.values()].find((u) => u.login === login);
      permissions.set(`${repos.get(fullName.toLowerCase()).id}|${user.id}`, level);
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
    setOutage(answer) {
      outage = answer;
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

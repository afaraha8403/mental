/**
 * `mental why` for teammates (M4): what a branch is about, and teammate work around a file.
 * Local overlay and local git only; nothing here uses the network.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { runGit } from "./git.mjs";
import { defaultBaseRef, plain, safeRepoPath } from "./team-presence.mjs";
import { overlapWith, readPeers, relatedWork, sessionDedupe, teamContext } from "./team-related.mjs";

const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;

/**
 * Answers "what is branch X about": first from teammates' presence (their stated intent), then from
 * git: the author and subject of the first commit that is on the branch and not on the default
 * branch, read from local and remote-tracking refs.
 * @param {{ tc: import("./team-related.mjs").TeamContext | null, gitRoot: string | null, env: NodeJS.ProcessEnv, name: string, now?: number }} opts
 */
export function branchAnswer({ tc, gitRoot, env, name, now = Date.now() }) {
  if (tc) {
    for (const p of readPeers(tc)) {
      const hit = p.presence.branches.find((b) => b.name === name);
      if (!hit && p.presence.branch !== name) continue;
      return {
        name, source: /** @type {const} */ ("presence"), handle: p.handle, intent: hit?.intent ?? p.presence.focus?.text ?? null,
        firstSeen: hit?.firstSeen ?? null, lastSeen: hit?.lastSeen ?? null, ageMin: Math.max(0, Math.floor((now - p.at) / 60000)),
        trust: /** @type {const} */ ("claimed"), untrusted: /** @type {const} */ (true),
      };
    }
  }
  if (!gitRoot) return null;
  const refs = runGit(gitRoot, ["for-each-ref", "--format=%(refname)", `refs/heads/${name}`, `refs/remotes/*/${name}`], { env });
  const ref = (refs.stdout || "").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.endsWith("/HEAD"))[0];
  if (refs.status !== 0 || !ref) return null;
  const base = defaultBaseRef(gitRoot, env);
  const range = base && base !== ref ? [`${base}..${ref}`] : [ref];
  const log = runGit(gitRoot, ["log", "--max-count=500", "--format=%H%x1f%an%x1f%ct%x1f%s", ...range], { env });
  const rows = (log.stdout || "").split(/\r?\n/).filter(Boolean);
  const first = rows[rows.length - 1];
  if (log.status !== 0 || !first) return { name, source: /** @type {const} */ ("git"), ref: ref.replace(/^refs\//, ""), commits: 0, author: null, subject: null, sha: null, at: null, ageMin: null, trust: /** @type {const} */ ("claimed"), untrusted: /** @type {const} */ (true) };
  const [sha, author, ct, subject = ""] = first.split("\x1f");
  const at = Number.parseInt(ct, 10) * 1000;
  return {
    name, source: /** @type {const} */ ("git"), ref: ref.replace(/^refs\//, ""), commits: rows.length,
    author: plain(author).slice(0, 40), subject: plain(subject).slice(0, 120), sha: sha.slice(0, 12), at: Number.isFinite(at) ? new Date(at).toISOString() : null,
    ageMin: Number.isFinite(at) ? Math.max(0, Math.floor((now - at) / 60000)) : null,
    trust: /** @type {const} */ ("claimed"), untrusted: /** @type {const} */ (true),
  };
}

/**
 * The `data.team` block of `mental why`, or null when there is nothing to add.
 * A file or `file:line` target gets related rows (decisions, working-on, commits by others) and
 * overlap; a branch name gets `branch`.
 * @param {{ where: any, home: string | null | undefined, env: NodeJS.ProcessEnv, target: string, data: { path: string | null, sha: string | null }, git: { branch: string | null, porcelain?: string } }} opts
 */
export function whyTeam({ where, home, env, target, data, git }) {
  const tc = home ? teamContext({ where, home, env }) : null;
  /** @type {Record<string, unknown>} */
  const team = {};
  const gitRoot = where.gitRoot ?? null;
  const raw = target.trim();
  const isFile = data.path && gitRoot && existsSync(join(gitRoot, data.path.split(":")[0]));
  if (!data.sha && !isFile && BRANCH_RE.test(raw)) {
    const answer = branchAnswer({ tc, gitRoot, env, name: raw });
    if (answer) team.branch = answer;
  }
  if (data.path && !team.branch) {
    const file = safeRepoPath(data.path);
    if (file) {
      const related = relatedWork({ tc, env, gitRoot, ctx: { paths: [file], branch: git.branch }, commits: true });
      if (related.length) team.related = home && where.id ? sessionDedupe(where.id, related, { home, env }) : related;
      const overlap = tc ? overlapWith(tc, [file]) : [];
      if (overlap.length) team.overlap = overlap;
    }
  }
  return Object.keys(team).length ? team : null;
}

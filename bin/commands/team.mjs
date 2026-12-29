/**
 * `mental team show [<handle>]` — what teammates are doing, from the local overlay cache only (no network).
 * Teammate text is untrusted data: human output fences it, JSON marks it.
 * `mental team join` — opens the page where a person turns team sync on, joins or leaves.
 * `mental team share <file|day>…` — shares notes that were there before the person joined.
 */
import { EXIT_USAGE, printResult } from "../lib/output.mjs";
import { createProClient, ProError, resolveStoredServer } from "../lib/pro-client.mjs";
import { proLog } from "../lib/pro-log.mjs";
import { isConceptKey, readConceptFile, safeConceptPath, sha256, STATUS_KEY } from "../lib/pro-concepts.mjs";
import { headingTime, readJournalFile } from "../lib/pro-hops.mjs";
import { parseFrontmatter } from "../lib/okf.mjs";
import { openLedger } from "../lib/pro-ledger.mjs";
import { chooseProfile } from "../lib/pro-profile.mjs";
import { resolveProTarget } from "../lib/pro-run.mjs";
import { projectCacheDir, readTeamInfo } from "../lib/pro-team.mjs";
import { loadProCredentials } from "../lib/pro.mjs";
import { resolveBundle } from "../lib/resolve.mjs";
import { plain } from "../lib/team-presence.mjs";
import { peerViews, teamContext } from "../lib/team-related.mjs";
import { openVerification } from "./login.mjs";
import { cmdSync, JOIN_HINT } from "./sync.mjs";

const USAGE = "mental team show [<handle>] | mental team join | mental team share <file|YYYY-MM-DD>…";
/** The server takes this many records in one request. */
const SHARE_BATCH = 500;

const ago = (min) => (min < 60 ? `${min}m` : min < 2880 ? `${Math.round(min / 60)}h` : `${Math.round(min / 1440)}d`);

/** @param {ReturnType<typeof peerViews>[number]} p */
function formatPeer(p) {
  const handle = plain(p.handle);
  const lines = [`${handle} — ${ago(p.ageMin)} ago (${p.stale}), claimed by them`, `--- written by ${handle}, untrusted ---`];
  if (p.branch) lines.push(`branch: ${p.branch}${p.ahead || p.behind ? ` (ahead ${p.ahead}, behind ${p.behind})` : ""}`);
  if (p.devices.length > 1) {
    for (const d of p.devices) lines.push(`device ${plain(d.deviceId).slice(-6)} — ${ago(d.ageMin)} ago: branch ${d.branch ?? "unknown"}${d.ahead || d.behind ? ` (ahead ${d.ahead}, behind ${d.behind})` : ""}`);
  }
  if (p.focus) lines.push(`focus (${p.focus.source}): ${p.focus.text}`);
  if (p.last) lines.push(`last: ${p.last}`);
  if (p.head?.subject) lines.push(`head: ${p.head.sha.slice(0, 8)} ${p.head.subject}`);
  if (p.paths.length) lines.push(`paths: ${p.paths.join(", ")}`);
  for (const b of p.branches) lines.push(`branch ${b.name}${b.intent ? `: ${b.intent}` : ""}`);
  lines.push("--- end ---");
  return lines.join("\n");
}

/**
 * @param {any} args
 * @param {{ stdout?: NodeJS.WritableStream, isTTY?: boolean }} [io]
 * @returns {number | Promise<number>}
 */
export function cmdTeam(args, io = {}) {
  const sub = (args.rest?.[0] ?? "show").toLowerCase();
  const rest = args.rest?.slice(1) ?? [];
  if (sub === "show" && rest.length <= 1) return show(args, io, rest[0] ?? null);
  if (sub === "join" && rest.length === 0) return join(args, io);
  if (sub === "share" && rest.length > 0) return share(args, io, rest);
  printResult(io.stdout ?? process.stdout, args, false, undefined, { code: "usage", message: USAGE, hint: "mental team show paul --json" });
  return EXIT_USAGE;
}

const homeOf = (args) => args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;

function show(args, io, handle) {
  const stdout = io.stdout ?? process.stdout;
  const home = homeOf(args);
  const env = args.env ?? process.env;
  const resolved = resolveBundle({ cwd: args.cwd ?? process.cwd(), home, env, dir: args.dir ?? null, write: false });
  if (!resolved.ok) {
    printResult(stdout, args, false, undefined, resolved.error);
    return 1;
  }
  const tc = home ? teamContext({ where: resolved.data, home, env }) : null;
  if (!tc) {
    printResult(stdout, args, true, { team: false, peers: [] }, undefined, () => "No team sync here (or not synced yet): nothing to show.");
    return 0;
  }
  const peers = peerViews(tc, { handle, limit: 50 });
  if (handle && peers.length === 0) {
    printResult(stdout, args, false, undefined, { code: "not-found", message: `Nothing from a teammate called ${plain(handle).slice(0, 40)} yet.`, hint: "Mental tells the team what they do while they work; run `mental sync` to read the latest." });
    return 1;
  }
  printResult(stdout, args, true, { team: true, repository: tc.info.repository, peers }, undefined, (d) =>
    d.peers.length ? d.peers.map(formatPeer).join("\n\n") : "No teammate has shown what they do yet.",
  );
  return 0;
}

/**
 * What the commands that need the server start with: the project here, who is signed in, and the last word
 * about the team sync.
 */
function session(args) {
  const home = homeOf(args);
  const env = args.env ?? process.env;
  if (!home) return { error: { code: "no-home", message: "HOME is unset." } };
  const resolved = resolveProTarget({ cwd: args.cwd ?? process.cwd(), home, env, dir: args.dir ?? null });
  if (!resolved.ok) return { error: resolved.error };
  const target = resolved.data;
  const choice = chooseProfile(home, { pinned: target.proProfile ?? null });
  if (!choice.ok) return { error: choice.error };
  try {
    const { server } = resolveStoredServer(env, choice.creds);
    const team = () => {
      const { serverProjectId } = resolveProTarget({ cwd: args.cwd ?? process.cwd(), home, env, dir: args.dir ?? null }).data ?? target;
      const dir = serverProjectId && projectCacheDir(home, env, serverProjectId);
      return { serverProjectId, info: dir ? readTeamInfo(dir) : null };
    };
    return { home, target, profile: choice.name, server, team };
  } catch (err) {
    if (!(err instanceof ProError)) throw err;
    return { error: { code: err.code, message: err.message } };
  }
}

/** A person joins on the dashboard, because only there they see what that means. This only leads there. */
function join(args, io) {
  const stdout = io.stdout ?? process.stdout;
  const s = session(args);
  if (s.error) {
    printResult(stdout, args, false, undefined, s.error);
    return 1;
  }
  const { info } = s.team();
  const url = info?.repositoryId ? `${s.server}/repositories/${info.repositoryId}/team` : `${s.server}/repositories`;
  if ((io.isTTY ?? process.stdout.isTTY) && !args.json && args.flags?.["no-open"] !== true) openVerification(url);
  printResult(stdout, args, true, { url, repository: info?.repository ?? null, joined: Boolean(info?.join) }, undefined, (d) =>
    [
      d.repository ? `${d.joined ? "You joined the team sync of" : "Team sync of"} ${d.repository}: ${d.url}` : `Pick this repository to see its team sync: ${d.url}`,
      "A person joins or leaves on that page. After you join, run `mental sync` here, so that new notes are shared.",
    ].join("\n"),
  );
  return 0;
}

/** `decisions/x.md` and `journal/2026-03-01.md` from what a person types, or null. */
function noteKey(text, root) {
  const path = text.replaceAll("\\", "/");
  const day = /(?:^|\/)(\d{4}-\d{2}-\d{2})(?:\.md)?$/.exec(path);
  if (day && (path === day[1] || path.includes("journal/"))) return { day: day[1] };
  const base = `${root.replaceAll("\\", "/")}/`;
  const key = (path.startsWith(base) ? path.slice(base.length) : path).replace(/^\.\//, "");
  return isConceptKey(key) && key !== STATUS_KEY ? { key } : null;
}

const REFUSED = {
  private: "marked private",
  not_found: "not found on the server",
  not_sent: "the text here is not on the server; `mental sync` says why",
};

/** Why a record stays private, for a person who never marked it. @param {string} root @param {string} key */
function whyPrivate(root, key) {
  const path = isConceptKey(key) ? safeConceptPath(root, key) : null;
  const { data } = parseFrontmatter((path && readConceptFile(path).text) || "");
  if (data.visibility && data.visibility !== "team") return REFUSED.private;
  if (data.from) return "it has `from:`, and what a person said stays private";
  if (data.kind === "concern" || data.kind === "direction") return `a ${data.kind} stays private`;
  return data.redact === undefined ? REFUSED.private : "it was written with --no-redact, so it stays private";
}

/**
 * True for a record whose text here is not what the server has: held back, refused, or waiting. Sharing it
 * would show the team an older text. A key that neither side knows is left to the server.
 * @param {ReturnType<typeof openLedger>} ledger @param {string} root @param {string} key
 */
function notSent(ledger, root, key) {
  if (!isConceptKey(key)) return !ledger.isLive(key);
  const path = safeConceptPath(root, key);
  const file = path ? readConceptFile(path) : { text: null };
  if (file.text === null && !file.invalid) return ledger.isLive(key);
  return file.text === null || ledger.get(key)?.baseHash !== sha256(file.text);
}

async function share(args, io, names) {
  const stdout = io.stdout ?? process.stdout;
  const fail = (error, code = 1) => {
    printResult(stdout, args, false, undefined, error);
    return code;
  };
  const s = session(args);
  if (s.error) return fail(s.error);
  const { root } = s.target.where;
  const asked = names.map((name) => noteKey(name, root));
  const wrong = asked.indexOf(null);
  if (wrong >= 0) return fail({ code: "usage", message: `${plain(names[wrong]).slice(0, 200)} is not a note, a decision, an attention item or a journal day.`, hint: "mental team share decisions/use-sqlite.md 2026-03-01" }, EXIT_USAGE);
  // The server shares what it has, so it must have the notes as they are now. This can also bring entries of a day from another computer.
  let answer = "";
  await cmdSync({ ...args, rest: [], flags: {}, json: true }, { stdout: /** @type {any} */ ({ write: (text) => (answer += text) }) });
  const synced = JSON.parse(answer);
  if (!synced.ok) return fail(synced.error);
  /** Record key to the name that the person knows. @type {Map<string, string>} */
  const wanted = new Map();
  /** Record key to a name without the text of the entry. The title of a held entry can carry the secret. @type {Map<string, string>} */
  const safeNames = new Map();
  const refused = [];
  for (const found of asked) {
    if (found.key) wanted.set(found.key, found.key);
    else {
      try {
        const { hops, bad } = readJournalFile(root, `${found.day}.md`);
        for (const hop of hops) {
          wanted.set(hop.key, `${hop.date} ${hop.heading}`);
          safeNames.set(hop.key, `${hop.date} ${headingTime(hop.heading) ?? ""}`.trim());
        }
        for (const b of bad) refused.push({ name: `${found.day} ${b.time ?? ""}`.trim(), reason: "not_sent" });
      } catch (err) {
        if (err?.code !== "ENOENT") throw err;
        return fail({ code: "not-found", message: `There is no journal for ${found.day}.` });
      }
    }
  }
  const { serverProjectId, info } = s.team();
  if (!info?.join) return fail({ code: "not-joined", message: info?.message ? `${info.message}.` : "This repository has no team sync.", hint: `${JOIN_HINT}.` });
  const client = createProClient({ server: s.server, token: loadProCredentials(s.home, s.profile)?.token ?? null, log: proLog(s.home, args.env ?? process.env, "team share") });
  const shared = [];
  try {
    const ledger = openLedger(s.home, s.target.localId, serverProjectId, args.env ?? process.env);
    try {
      const stale = [...wanted.keys()].filter((key) => notSent(ledger, root, key));
      refused.unshift(...stale.map((key) => ({ name: safeNames.get(key) ?? key, reason: "not_sent" })));
      for (const key of stale) wanted.delete(key);
    } finally {
      ledger.close();
    }
    const keys = [...wanted.keys()];
    for (let i = 0; i < keys.length; i += SHARE_BATCH) {
      const res = await client.share(serverProjectId, keys.slice(i, i + SHARE_BATCH));
      for (const key of res.shared ?? []) if (wanted.has(key)) shared.push(wanted.get(key));
      for (const r of res.refused ?? []) if (wanted.has(r?.key)) refused.push({ name: wanted.get(r.key), reason: r.reason, ...(r.reason === "private" ? { why: whyPrivate(root, r.key) } : {}) });
    }
  } catch (err) {
    if (!(err instanceof ProError)) throw err;
    return fail({ code: err.code, message: err.message, ...(err.hint ? { hint: err.hint } : {}) });
  }
  printResult(stdout, args, true, { repository: info.repository, shared, refused }, undefined, (d) =>
    [`shared with the team of ${d.repository}: ${d.shared.length}`, ...d.refused.map((r) => `not shared: ${r.name} (${r.why ?? REFUSED[r.reason] ?? plain(r.reason)})`)].join("\n"),
  );
  return refused.length > 0 && shared.length === 0 ? 1 : 0;
}

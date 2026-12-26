#!/usr/bin/env node
/**
 * Operator tool for Mental Pro grants (preview, no billing yet).
 *
 *   node scripts/pro.mjs grant  OWNER [--until YYYY-MM-DD] [--note <text>] TARGET
 *   node scripts/pro.mjs revoke OWNER TARGET
 *   node scripts/pro.mjs list   [OWNER] [--json] TARGET
 *   node scripts/pro.mjs requests [--json] TARGET
 *   node scripts/pro.mjs link   --account <id> --github <login> TARGET
 *
 * OWNER is `--account <id>`, `--github <login>`, `--email <e>`, `--team <slug>` or `--repo <owner/name>`. A GitHub
 * login can change hands, so this script asks the public GitHub API for the user's numeric id and matches on that.
 * A repository must have the Mental GitHub App, and a person must have opened the dashboard since: Mental knows it
 * from then on. The grant follows the repository through a new name. `revoke` ends the grant of the repository that
 * has one, and `list` shows the grants of every repository that Mental knows by this name, with their ids. When two
 * have a grant, `--repo <id>` names one.
 *
 * `requests` lists the open "Request access" asks from the dashboard. A grant to an account closes
 * that account's open request.
 *
 * `link` connects an account from before GitHub sign-in to a GitHub user, who can then sign in to it.
 * It never replaces a connection.
 *
 * TARGET is `--remote` (production D1 `mental-pro`) or `--local --persist-to <dir>`
 * (a local D1 under <dir>; apply the migrations there first with
 * `npx wrangler d1 migrations apply mental-pro --local --persist-to <dir>`).
 * `--dry-run` prints the SQL and writes nothing.
 *
 * Renewal rule: `grant` on an owner that already has an active `grant` row
 * moves that row's end date (and note); otherwise it adds a row. Run it again
 * with a later `--until` (or none for open-ended) to renew.
 *
 * Why the SQL is built here and not bound: `wrangler d1 execute` accepts only
 * a SQL text, with no way to bind parameters. So every value is validated
 * against a strict allowlist first (a value with a quote, backslash, control
 * character or semicolon never gets this far), is then written as a SQLite
 * string literal with `'` doubled, and the numbers are integers computed in
 * this process. Wrangler starts without a shell, and gets the SQL as one
 * `--command` argument: with `--remote --file` it uses the bulk import, which
 * returns statistics and not the rows this script reads.
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const DAY_MS = 86_400_000;
const GRACE_DAYS = 14; // keep equal to GRACE_DAYS in src/entitlements.ts
const SERVICE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const fail = (message) => {
  console.error(`pro: ${message}`);
  process.exit(1);
};

/** Lowercase address as the service stores it (`email_norm`): conservative allowlist, 254 chars. */
export function validEmail(value) {
  const email = String(value ?? "").trim().toLowerCase();
  if (email.length > 254 || !/^[a-z0-9._+-]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(email)) return null;
  return email;
}

/** Team slug: lowercase letters and digits separated by single dashes (what the service generates), 60 chars. */
export function validSlug(value) {
  const slug = String(value ?? "");
  return slug.length <= 60 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) ? slug : null;
}

/** GitHub login: letters, digits, `-` and `_` (managed users), 39 chars. */
export function validLogin(value) {
  const login = String(value ?? "");
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/.test(login) ? login : null;
}

/** Account id as the service makes it: `acc_` and letters and digits. */
export function validAccountId(value) {
  const id = String(value ?? "");
  return /^acc_[A-Za-z0-9]{1,40}$/.test(id) ? id : null;
}

/** `owner/name` of a GitHub repository. */
export function validRepo(value) {
  const name = String(value ?? "");
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}\/[A-Za-z0-9._-]{1,100}$/.test(name) ? name : null;
}

/** Repository id as the service makes it: `repo_` and letters and digits. */
export function validRepoId(value) {
  const id = String(value ?? "");
  return /^repo_[A-Za-z0-9_]{1,40}$/.test(id) ? id : null;
}

/** Asks GitHub which user has this login now. `GITHUB_API_BASE` is for tests and never applies to production. */
async function githubUser(login, remote) {
  const base = (!remote && process.env.GITHUB_API_BASE) || "https://api.github.com";
  let res;
  try {
    res = await fetch(`${base}/users/${login}`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "mental-pro" },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return fail("could not reach GitHub");
  }
  if (res.status === 404) fail(`GitHub has no user ${login}`);
  if (!res.ok) fail(`GitHub answered ${res.status}`);
  const user = await res.json();
  if (!Number.isSafeInteger(user.id) || validLogin(user.login) === null || user.type !== "User") fail(`${login} is not a GitHub user`);
  return { id: String(user.id), login: user.login };
}

/** `YYYY-MM-DD` that is a real calendar day. Returns the instant that day ends (UTC), or null. */
export function endOfDay(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? ""));
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const start = Date.UTC(y, mo - 1, d);
  const back = new Date(start);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  return start + DAY_MS;
}

/** Note: letters, digits, space and `. , : ; _ - # ( ) @ / +`, at most 200 characters. No quotes, no backslash. */
export function validNote(value) {
  const note = String(value ?? "");
  return note.length <= 200 && /^[A-Za-z0-9 .,:;_\-#()@/+]*$/.test(note) ? note : null;
}

/** SQLite string literal. Only ever called with an already validated value. */
const lit = (value) => `'${String(value).replaceAll("'", "''")}'`;

/** Target of a statement: the owner type and the SQL that yields its `owner_id`. An address counts only once verified: an unverified claim is no proof of who holds it. */
function owner(target, command, now) {
  if (target.account) {
    const from = `FROM accounts WHERE id = ${lit(target.account)} AND deleted_at IS NULL`;
    return { type: "account", id: `(SELECT id ${from})`, exists: `SELECT COUNT(*) AS n ${from}` };
  }
  if (target.github) {
    const from = `FROM connections WHERE provider = 'github' AND host = 'github.com' AND provider_user_id = ${lit(target.github.id)} AND ${ALIVE}`;
    return { type: "account", id: `(SELECT account_id ${from})`, exists: `SELECT COUNT(*) AS n ${from}` };
  }
  if (target.repo) {
    // An old repository can still have a name that a newer one took over: the one seen last has it. When
    // two were seen at the same time, nobody knows which, and the id is NULL.
    const which = validRepoId(target.repo) ? `id = ${lit(target.repo)}` : `host || '/' || lower(full_name) = ${lit(`github.com/${target.repo.toLowerCase()}`)}`;
    const named = `FROM repositories WHERE ${which} AND provider = 'github'`;
    // A repository that lost the app can be deleted or have a new owner, so it gets no grant. For
    // `revoke` only the one with the grant counts: a newer repository with its old name must not hide it.
    const from =
      command === "revoke"
        ? `${named} AND EXISTS (SELECT 1 FROM entitlements g WHERE g.owner_type = 'repository' AND g.owner_id = repositories.id AND g.feature = 'pro' AND g.source = 'grant' AND ${ACTIVE(now, "g.")})`
        : `${named} AND installation_id IS NOT NULL`;
    const newest = command === "revoke" ? "" : `AND updated_at = (SELECT MAX(updated_at) ${from})`;
    const id = `(SELECT MIN(id) ${from} ${newest} HAVING COUNT(*) = 1)`;
    return { type: "repository", id, all: `(SELECT id ${named})`, exists: `SELECT COUNT(*) AS n, ${id} IS NULL AS unclear ${from}` };
  }
  const address = `FROM account_emails WHERE email_norm = ${lit(target.email)} AND verified_at IS NOT NULL AND ${ALIVE}`;
  return target.email
    ? { type: "account", id: `(SELECT account_id ${address})`, exists: `SELECT COUNT(*) AS n ${address}` }
    : { type: "team", id: `(SELECT id FROM teams WHERE slug = ${lit(target.slug)})`, exists: `SELECT COUNT(*) AS n FROM teams WHERE slug = ${lit(target.slug)}` };
}

/** SQL condition on a row with an `account_id`: the account is not being deleted. */
const ALIVE = "EXISTS (SELECT 1 FROM accounts a WHERE a.id = account_id AND a.deleted_at IS NULL)";

const ACTIVE = (now, alias = "") => `(${alias}ends_at IS NULL OR ${alias}ends_at > ${now})`;

/** SQL for how an account is shown: its address, or `@login` when it has none. */
const WHO = (accountId) => `COALESCE((SELECT email_norm FROM account_emails WHERE account_id = ${accountId} ORDER BY is_primary DESC, email_norm LIMIT 1), (SELECT '@' || login FROM connections WHERE account_id = ${accountId} ORDER BY provider LIMIT 1))`;

const LIST_SQL = (where) => `SELECT e.owner_type AS type, e.owner_id AS id,
  CASE e.owner_type
    WHEN 'account' THEN ${WHO("e.owner_id")}
    WHEN 'repository' THEN (SELECT full_name FROM repositories WHERE id = e.owner_id)
    ELSE (SELECT slug FROM teams WHERE id = e.owner_id) END AS who,
  e.source, e.starts_at, e.ends_at, e.note
FROM entitlements e WHERE e.feature = 'pro' ${where} ORDER BY e.starts_at, e.rowid`;

const REQUESTS_SQL = `SELECT ${WHO("r.account_id")} AS who, r.account_id, r.created_at, r.message
FROM pro_access_requests r WHERE r.closed_at IS NULL ORDER BY r.created_at, r.rowid`;

/** Builds the SQL file text for a command. The first statement always checks that the target exists. */
export function buildSql(command, target, opts, now) {
  if (command === "link") {
    const account = lit(target.account);
    const user = lit(target.github.id);
    const known = `(SELECT COUNT(*) FROM accounts WHERE id = ${account} AND deleted_at IS NULL)`;
    const linked = `(SELECT COUNT(*) FROM connections WHERE account_id = ${account} AND provider = 'github' AND host = 'github.com')`;
    const taken = `(SELECT COUNT(*) FROM connections WHERE provider = 'github' AND host = 'github.com' AND provider_user_id = ${user})`;
    return [
      `SELECT ${known} AS known, ${linked} AS linked, ${taken} AS taken`,
      `INSERT INTO connections (account_id, provider, host, provider_user_id, login, updated_at)
       SELECT ${account}, 'github', 'github.com', ${user}, ${lit(target.github.login)}, ${now} WHERE ${known} = 1 AND ${linked} = 0 AND ${taken} = 0 RETURNING account_id`,
    ];
  }
  const o = target && (target.account || target.github || target.email || target.slug || target.repo) ? owner(target, command, now) : null;
  const listWhere = o ? `AND e.owner_type = ${lit(o.type)} AND e.owner_id IN ${o.all ?? o.id}` : "";
  if (command === "list") return [LIST_SQL(listWhere)];
  if (command === "requests") return [REQUESTS_SQL];
  const sql = [o.exists];
  if (command === "grant") {
    const ends = opts.endsAt === null ? "NULL" : String(opts.endsAt);
    const note = opts.note === null ? "NULL" : lit(opts.note);
    sql.push(
      `UPDATE entitlements SET ends_at = ${ends}, note = ${note} WHERE owner_type = ${lit(o.type)} AND owner_id = ${o.id} AND feature = 'pro' AND source = 'grant' AND ${ACTIVE(now)}`,
      `INSERT INTO entitlements (owner_type, owner_id, feature, source, starts_at, ends_at, note)
       SELECT ${lit(o.type)}, ${o.id}, 'pro', 'grant', ${now}, ${ends}, ${note}
       WHERE ${o.id} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM entitlements x WHERE x.owner_type = ${lit(o.type)} AND x.owner_id = ${o.id} AND x.feature = 'pro' AND x.source = 'grant' AND ${ACTIVE(now, "x.")})`,
    );
    if (o.type === "account") sql.push(`UPDATE pro_access_requests SET closed_at = ${now} WHERE account_id = ${o.id} AND closed_at IS NULL`);
  } else {
    sql.push(
      `UPDATE entitlements SET ends_at = ${now} WHERE owner_type = ${lit(o.type)} AND owner_id = ${o.id} AND feature = 'pro' AND source = 'grant' AND ${ACTIVE(now)}`,
    );
  }
  sql.push(LIST_SQL(listWhere));
  return sql;
}

/** Status of a grant row at `now`: active, grace (until a date) or ended. */
export function statusOf(row, now) {
  if (row.ends_at === null || row.ends_at > now) return "active";
  const graceEnd = row.ends_at + GRACE_DAYS * DAY_MS;
  return now < graceEnd ? `grace until ${new Date(graceEnd).toISOString().slice(0, 10)}` : "ended";
}

async function parse(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        email: { type: "string", multiple: true },
        team: { type: "string", multiple: true },
        repo: { type: "string", multiple: true },
        github: { type: "string", multiple: true },
        account: { type: "string", multiple: true },
        until: { type: "string", multiple: true },
        note: { type: "string", multiple: true },
        remote: { type: "boolean" },
        local: { type: "boolean" },
        "persist-to": { type: "string" },
        "dry-run": { type: "boolean" },
        json: { type: "boolean" },
      },
    });
  } catch (error) {
    fail(error.message);
  }
  const { positionals } = parsed;
  // A repeated option is refused: parseArgs would otherwise keep only the last one silently.
  const values = { ...parsed.values };
  for (const name of ["email", "team", "repo", "github", "account", "until", "note"]) {
    if (values[name] === undefined) continue;
    if (values[name].length !== 1) fail(`--${name} may be given once`);
    values[name] = values[name][0];
  }
  const command = positionals[0];
  if (positionals.length !== 1 || !["grant", "revoke", "list", "requests", "link"].includes(command)) fail("usage: pro.mjs grant|revoke|list|requests|link ... (see the header of this file)");
  const owners = ["account", "github", "email", "team", "repo"].filter((name) => values[name] !== undefined);
  if (command === "link") {
    if (owners.join() !== "account,github") fail("link needs --account and --github");
  } else if (owners.length > 1) fail("use one of --account, --github, --email, --team and --repo");
  if (command === "requests" && owners.length) fail("requests takes no owner");
  if ((command === "grant" || command === "revoke") && !owners.length) fail(`${command} needs --account, --github, --email, --team or --repo`);
  if (command !== "grant" && (values.until !== undefined || values.note !== undefined)) fail("--until and --note belong to grant");
  const target = {};
  if (values.email !== undefined) target.email = validEmail(values.email) ?? fail("--email is not a plain email address");
  if (values.team !== undefined) target.slug = validSlug(values.team) ?? fail("--team must be a team slug (lowercase letters, digits, single dashes)");
  if (values.repo !== undefined) target.repo = validRepo(values.repo) ?? validRepoId(values.repo) ?? fail("--repo must be owner/name of a GitHub repository, or its id from `list`");
  if (values.account !== undefined) target.account = validAccountId(values.account) ?? fail("--account must be an account id (acc_...)");
  if (values.github !== undefined && validLogin(values.github) === null) fail("--github must be a GitHub login");
  const opts = { endsAt: null, note: null };
  if (values.until !== undefined) {
    opts.endsAt = endOfDay(values.until) ?? fail("--until must be a real date as YYYY-MM-DD");
    if (opts.endsAt <= Date.now()) fail("--until is in the past; use revoke to end a grant");
  }
  if (values.note !== undefined) opts.note = validNote(values.note) ?? fail("--note may use letters, digits, space and . , : ; _ - # ( ) @ / + only (max 200)");
  if (Boolean(values.remote) === Boolean(values.local)) fail("choose exactly one of --remote or --local --persist-to <dir>");
  if (values.local && !values["persist-to"]) fail("--local needs --persist-to <dir>");
  if (values.remote && values["persist-to"]) fail("--persist-to belongs to --local");
  if (values.github !== undefined) target.github = await githubUser(values.github, Boolean(values.remote));
  return { command, target, opts, values };
}

function wrangler(args) {
  const bin = path.join(path.dirname(createRequire(import.meta.url).resolve("wrangler/package.json")), "bin", "wrangler.js");
  const run = spawnSync(process.execPath, [bin, ...args], {
    cwd: SERVICE_DIR,
    encoding: "utf8",
    // `--json` prints through wrangler's logger, so a caller that set WRANGLER_LOG=warn (the e2e harness) would get empty output.
    env: { ...process.env, WRANGLER_LOG: "log" },
  });
  if (run.status !== 0) fail(`wrangler failed\n${run.stdout}${run.stderr}`);
  const start = run.stdout.indexOf("[");
  try {
    return JSON.parse(run.stdout.slice(start));
  } catch {
    return fail(`could not read wrangler output\n${run.stdout}`);
  }
}

/** A request message as one printable line: control characters (terminal escapes) become spaces. */
const oneLine = (text) => String(text ?? "").replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim();

function renderRequests(rows, asJson) {
  if (asJson) return console.log(JSON.stringify(rows, null, 2));
  if (rows.length === 0) return console.log("no open requests");
  for (const r of rows) {
    console.log(`${new Date(r.created_at).toISOString().slice(0, 10)}  ${String(r.who ?? "?").padEnd(32)}  ${r.account_id}${r.message ? `  ${oneLine(r.message)}` : ""}`);
  }
}

function render(rows, now, asJson) {
  const out = rows.map((r) => ({ ...r, status: statusOf(r, now) }));
  if (asJson) return console.log(JSON.stringify(out, null, 2));
  if (out.length === 0) return console.log("no grants");
  const day = (t) => (t === null ? "open-ended" : new Date(t).toISOString().slice(0, 10));
  for (const r of out) {
    console.log(`${r.type.padEnd(7)} ${String(r.who ?? "?").padEnd(32)} ${r.source.padEnd(6)} from ${day(r.starts_at)} to ${day(r.ends_at)}  ${r.status}${r.type === "repository" ? `  ${r.id}` : ""}${r.note ? `  (${r.note})` : ""}`);
  }
}

async function main() {
  const { command, target, opts, values } = await parse(process.argv.slice(2));
  const now = Date.now();
  const sql = buildSql(command, target, opts, now).join(";\n") + ";\n";
  if (values["dry-run"]) return console.log(sql);

  const where = values.remote ? ["--remote"] : ["--local", "--persist-to", path.resolve(values["persist-to"])];
  const results = wrangler(["d1", "execute", "mental-pro", ...where, "--command", sql, "--json"]);
  if (command === "requests") return renderRequests(results.at(-1).results, values.json);
  if (command === "list") return render(results.at(-1).results, now, values.json);
  if (command === "link") {
    const { known, linked, taken } = results[0].results[0];
    if (!known) fail("no such account; nothing changed");
    if (linked) fail("this account already has a GitHub user; nothing changed");
    if (taken) fail(`@${target.github.login} already signs in to an account; nothing changed`);
    // Somebody can sign in or delete the account between the check and the write.
    if (results[1].results.length !== 1) fail("the account or the GitHub user changed meanwhile; nothing changed");
    return console.log(`@${target.github.login} now signs in to ${target.account}`);
  }
  if (command === "revoke" && target.repo && results[0].results[0].n === 0) fail("no repository with this name has an active grant; nothing changed");
  if (results[0].results[0].n === 0) fail(`no such ${target.account ? "account" : target.github ? "account for this GitHub user" : target.email ? "verified account email" : target.repo ? "repository that Mental knows (install the app on it and open the dashboard first)" : "team slug"}; nothing changed`);
  if (command === "revoke" && results[0].results[0].unclear) fail("more than one repository with this name has an active grant; see their ids with `list --repo` and use `--repo <id>`; nothing changed");
  if (results[0].results[0].unclear) fail("Mental knows more than one repository with this name; open the dashboard on an account that can see it and try again; nothing changed");
  render(results.at(-1).results, now, values.json);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();

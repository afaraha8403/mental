// Runs scripts/pro.mjs against a fresh local D1 in a scratch directory.
// Plain node:test (not vitest): the vitest pool runs inside workerd and cannot spawn processes.
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { startFakeGitHub } from "../e2e/fake-github.mjs";

const SERVICE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(SERVICE, "scripts", "pro.mjs");
const DAY = 86_400_000;
let dir;
let github;

const sh = (cmd, args) => spawnSync(cmd, args, { cwd: SERVICE, encoding: "utf8" });
const pro = (...args) => sh("node", [SCRIPT, ...args]);
/** Runs the script without blocking this process, which also serves the fake GitHub. */
const proGitHub = (...args) =>
  new Promise((resolve) =>
    execFile("node", [SCRIPT, ...args], { cwd: SERVICE, encoding: "utf8", env: { ...process.env, GITHUB_API_BASE: github.apiBase } }, (error, stdout, stderr) =>
      resolve({ status: error ? 1 : 0, stdout, stderr }),
    ),
  );
const local = () => ["--local", "--persist-to", dir];
const rows = (...args) => JSON.parse(pro("list", "--json", ...local(), ...args).stdout);
const sql = (command) => {
  const r = sh("npx", ["wrangler", "d1", "execute", "mental-pro", ...local(), "--command", command, "--json"]);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  return JSON.parse(r.stdout.slice(r.stdout.indexOf("[")))[0].results;
};

before(async () => {
  github = await startFakeGitHub("http://localhost/auth/github/callback");
  dir = mkdtempSync(path.join(tmpdir(), "mental-pro-test-"));
  const mig = sh("npx", ["wrangler", "d1", "migrations", "apply", "mental-pro", ...local()]);
  assert.equal(mig.status, 0, mig.stderr + mig.stdout);
  sql(
    "INSERT INTO accounts (id, created_at) VALUES ('acc_a', 1), ('acc_b', 1); " +
      "INSERT INTO account_emails (email_norm, account_id, verified_at, is_primary) VALUES ('a@example.com', 'acc_a', 1, 1), ('b@example.com', 'acc_b', 1, 1); " +
      "INSERT INTO teams (id, name, slug, created_by, created_at) VALUES ('team_x', 'X', 'acme-robotics', 'acc_a', 1)",
  );
});
after(async () => {
  await github?.stop();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("scripts/pro.mjs", () => {
  it("lists nothing on a fresh database", () => {
    assert.deepEqual(rows(), []);
  });

  it("grants a repository that Mental knows, by any case of its name, and revokes it", () => {
    sql("INSERT INTO repositories (id, provider, host, provider_repo_id, full_name, owner_id, installation_id, updated_at) VALUES ('repo_old', 'github', 'github.com', '1', 'Acme/App', '9', '5', 1), ('repo_new', 'github', 'github.com', '2', 'Acme/App', '9', '5', 2)");
    const unknown = pro("grant", "--repo", "acme/nothing", ...local());
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /no such repository/);
    assert.equal(pro("grant", "--repo", "acme/app; DROP", ...local()).status, 1);
    sql("UPDATE repositories SET updated_at = 2");
    const twice = pro("grant", "--repo", "acme/app", ...local());
    assert.equal(twice.status, 1);
    assert.match(twice.stderr, /more than one repository/);
    assert.deepEqual(sql("SELECT * FROM entitlements"), []);
    sql("UPDATE repositories SET installation_id = NULL");
    const gone = pro("grant", "--repo", "acme/app", ...local());
    assert.equal(gone.status, 1);
    assert.match(gone.stderr, /no such repository.*install the app/);
    sql("UPDATE repositories SET installation_id = '5'; UPDATE repositories SET updated_at = 1 WHERE id = 'repo_old'");
    const r = pro("grant", "--repo", "acme/app", ...local());
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(sql("SELECT owner_type, owner_id, ends_at FROM entitlements"), [{ owner_type: "repository", owner_id: "repo_new", ends_at: null }]);
    assert.equal(rows("--repo", "acme/app")[0].who, "Acme/App");
    // A newer repository with the same name must not hide the grant, also when the app is gone.
    sql("UPDATE repositories SET updated_at = 3, installation_id = NULL WHERE id = 'repo_old'");
    assert.equal(rows("--repo", "acme/app")[0].status, "active");
    assert.equal(pro("revoke", "--repo", "acme/app", ...local()).status, 0);
    assert.notEqual(rows("--repo", "acme/app")[0].ends_at, null);
    const again = pro("revoke", "--repo", "acme/app", ...local());
    assert.equal(again.status, 1);
    assert.match(again.stderr, /active grant/);

    // Two repositories that had the name at different times can both hold a grant. Their ids tell them apart.
    sql("DELETE FROM entitlements; UPDATE repositories SET updated_at = 1, installation_id = '5'");
    for (const id of ["repo_old", "repo_new"]) assert.equal(pro("grant", "--repo", id, ...local()).status, 0);
    const both = pro("revoke", "--repo", "acme/app", ...local());
    assert.equal(both.status, 1);
    assert.match(both.stderr, /list --repo.*--repo <id>/);
    assert.deepEqual(rows("--repo", "acme/app").map((r) => r.id), ["repo_old", "repo_new"]);
    assert.match(pro("list", "--repo", "acme/app", ...local()).stdout, /repo_old[\s\S]*repo_new/);
    assert.equal(pro("revoke", "--repo", "repo_old", ...local()).status, 0);
    assert.deepEqual(rows("--repo", "acme/app").map((r) => r.ends_at === null), [false, true]);
    assert.equal(pro("revoke", "--repo", "acme/app", ...local()).status, 0);
    sql("DELETE FROM entitlements; DELETE FROM repositories");
  });

  it("grants account Pro open-ended with a note, and list shows it", () => {
    const r = pro("grant", "--email", "A@Example.com", "--note", "friend of the project #1", ...local());
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /a@example\.com/);
    const [row] = rows("--email", "a@example.com");
    assert.deepEqual({ type: row.type, who: row.who, source: row.source, ends_at: row.ends_at, note: row.note, status: row.status }, {
      type: "account", who: "a@example.com", source: "grant", ends_at: null, note: "friend of the project #1", status: "active",
    });
    assert.deepEqual(sql("SELECT owner_id FROM entitlements"), [{ owner_id: "acc_a" }]);
  });

  it("renews an active grant in place: one row, new end date", () => {
    const r = pro("grant", "--email", "a@example.com", "--until", "2099-01-31", ...local());
    assert.equal(r.status, 0, r.stderr);
    const all = rows("--email", "a@example.com");
    assert.equal(all.length, 1);
    assert.equal(all[0].ends_at, Date.UTC(2099, 0, 31) + DAY);
    assert.equal(all[0].note, null);
  });

  it("grants team Pro by slug, separate from the account row", () => {
    const r = pro("grant", "--team", "acme-robotics", "--until", "2099-06-30", "--note", "pilot", ...local());
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(sql("SELECT owner_type, owner_id FROM entitlements ORDER BY owner_type"), [
      { owner_type: "account", owner_id: "acc_a" },
      { owner_type: "team", owner_id: "team_x" },
    ]);
    assert.equal(rows("--team", "acme-robotics").length, 1);
    assert.equal(rows().length, 2);
  });

  it("revoke ends the grant now; the row stays, status becomes grace", () => {
    const before = Date.now();
    const r = pro("revoke", "--email", "a@example.com", ...local());
    assert.equal(r.status, 0, r.stderr);
    const [row] = rows("--email", "a@example.com");
    assert.ok(row.ends_at >= before && row.ends_at <= Date.now());
    assert.match(row.status, /^grace until /);
    assert.equal(rows("--team", "acme-robotics")[0].status, "active");
  });

  it("a grant after a revoke adds a new row (history is kept)", () => {
    assert.equal(pro("grant", "--email", "a@example.com", ...local()).status, 0);
    assert.deepEqual(rows("--email", "a@example.com").map((r) => r.status.startsWith("grace") ? "grace" : r.status), ["grace", "active"]);
  });

  it("refuses an unknown email or team and changes nothing", () => {
    const count = () => sql("SELECT COUNT(*) AS n FROM entitlements")[0].n;
    const n = count();
    for (const args of [["grant", "--email", "nobody@example.com"], ["grant", "--team", "no-such-team"]]) {
      const r = pro(...args, ...local());
      assert.notEqual(r.status, 0, args.join(" "));
    }
    assert.equal(count(), n);
    // An existing account with no grant: revoke is a harmless no-op.
    assert.equal(pro("revoke", "--email", "b@example.com", ...local()).status, 0);
    assert.equal(count(), n);
  });

  it("rejects injection attempts and bad input before any SQL runs", () => {
    const n = sql("SELECT COUNT(*) AS n FROM entitlements")[0].n;
    const bad = [
      ["grant", "--email", "a@example.com'; DROP TABLE entitlements; --"],
      ["grant", "--email", "a@example.com\" OR 1=1"],
      ["grant", "--email", "x@example.com,a@example.com"],
      ["grant", "--team", "acme'; DELETE FROM teams; --"],
      ["grant", "--team", "Acme Robotics"],
      ["grant", "--team", "acme-robotics", "--note", "x'); DROP TABLE entitlements; --"],
      ["grant", "--team", "acme-robotics", "--note", "back\\slash"],
      ["grant", "--team", "acme-robotics", "--note", "line\nbreak"],
      ["grant", "--email", "a@example.com", "--until", "2099-01-01'; --"],
      ["grant", "--email", "a@example.com", "--until", "2099-02-30"],
      ["grant", "--email", "a@example.com", "--until", "2001-01-01"],
      ["grant", "--email", "a@example.com", "--email", "b@example.com"],
      ["revoke", "--email", "a@example.com", "--note", "x"],
      ["list", "--email", "' OR 1=1 --"],
    ];
    for (const args of bad) {
      const r = pro(...args, ...local());
      assert.notEqual(r.status, 0, args.join(" "));
      assert.match(r.stderr, /^pro: /, args.join(" "));
    }
    assert.equal(sql("SELECT COUNT(*) AS n FROM entitlements")[0].n, n);
    assert.equal(sql("SELECT COUNT(*) AS n FROM teams")[0].n, 1);
  });

  it("requires exactly one target and --persist-to with --local", () => {
    assert.notEqual(pro("list").status, 0);
    assert.notEqual(pro("list", "--local").status, 0);
    assert.notEqual(pro("list", "--remote", "--local", "--persist-to", dir).status, 0);
    assert.notEqual(pro("list", "--remote", "--persist-to", dir).status, 0);
  });

  it("dry-run prints the SQL and runs nothing; a quote is rejected even there", () => {
    const r = pro("grant", "--email", "a@example.com", "--note", "o'brien", "--dry-run", "--remote");
    assert.equal(r.status, 1, "a note with a quote is rejected even in dry-run");
    const ok = pro("grant", "--email", "a@example.com", "--note", "ok note", "--dry-run", "--remote");
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /email_norm = 'a@example\.com'/);
  });

  it("refuses to grant to an unverified address, and grants once it is verified", () => {
    sql("INSERT INTO account_emails (email_norm, account_id, verified_at, is_primary) VALUES ('pending@example.com', 'acc_b', NULL, 0)");
    const before = sql("SELECT COUNT(*) AS n FROM entitlements")[0].n;
    const refused = pro("grant", "--email", "pending@example.com", ...local());
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /no such verified account email/);
    assert.equal(sql("SELECT COUNT(*) AS n FROM entitlements")[0].n, before, "nothing was written");
    assert.deepEqual(rows("--email", "pending@example.com"), []);

    sql("UPDATE account_emails SET verified_at = 5 WHERE email_norm = 'pending@example.com'");
    const granted = pro("grant", "--email", "pending@example.com", ...local());
    assert.equal(granted.status, 0, granted.stderr);
    assert.equal(rows("--email", "pending@example.com").length, 1);
  });

  it("lists open access requests, and grant closes that account's request", () => {
    sql(
      "INSERT INTO accounts (id, created_at) VALUES ('acc_r', 1); " +
        "INSERT INTO account_emails (email_norm, account_id, verified_at, is_primary) VALUES ('r@example.com', 'acc_r', 1, 1); " +
        "INSERT INTO pro_access_requests (id, account_id, message, created_at) VALUES ('par_1', 'acc_r', 'hello \u001b[31mred', 1700000000000)",
    );
    const listed = JSON.parse(pro("requests", "--json", ...local()).stdout);
    assert.deepEqual(listed.map((r) => r.who), ["r@example.com"]);
    const text = pro("requests", ...local()).stdout;
    assert.match(text, /r@example\.com/);
    assert.doesNotMatch(text, /\u001b/, "control characters from a message never reach the terminal");
    assert.notEqual(pro("requests", "--email", "r@example.com", ...local()).status, 0);

    const granted = pro("grant", "--email", "r@example.com", ...local());
    assert.equal(granted.status, 0, granted.stderr);
    assert.deepEqual(JSON.parse(pro("requests", "--json", ...local()).stdout), []);
    assert.equal(sql("SELECT closed_at IS NOT NULL AS closed FROM pro_access_requests WHERE id = 'par_1'")[0].closed, 1);
  });

  it("links an account to a GitHub user once, then grants by login, also after a rename", async () => {
    sql("INSERT INTO accounts (id, created_at) VALUES ('acc_l', 1), ('acc_m', 1)");
    const user = github.fake.addUser({ login: "octo-link" });
    const other = github.fake.addUser({ login: "octo-other" });
    const link = (account, login) => proGitHub("link", "--account", account, "--github", login, ...local());

    assert.match((await link("acc_none", "octo-link")).stderr, /no such account/);
    assert.match((await link("acc_l", "nobody-here")).stderr, /GitHub has no user/);
    assert.match((await link("acc_l'; --", "octo-link")).stderr, /account id/);
    // Somebody else takes the GitHub user between the check and the write.
    sql("CREATE TRIGGER lost_race BEFORE INSERT ON connections BEGIN SELECT RAISE(IGNORE); END");
    const lost = await link("acc_l", "octo-link");
    assert.equal(lost.status, 1, lost.stdout);
    assert.match(lost.stderr, /nothing changed/);
    sql("DROP TRIGGER lost_race");
    const linked = await link("acc_l", "octo-link");
    assert.equal(linked.status, 0, linked.stderr);
    assert.match((await link("acc_l", other.login)).stderr, /already has a GitHub user/);
    assert.match((await link("acc_m", "octo-link")).stderr, /already signs in/);
    assert.deepEqual(sql("SELECT account_id, provider_user_id, login, access_enc FROM connections"), [
      { account_id: "acc_l", provider_user_id: String(user.id), login: "octo-link", access_enc: null },
    ]);

    github.fake.renameUser(user.id, "octo-renamed");
    const granted = await proGitHub("grant", "--github", "octo-renamed", ...local());
    assert.equal(granted.status, 0, granted.stderr);
    assert.deepEqual(rows().filter((r) => r.who === "@octo-link").map((r) => r.status), ["active"]);
    const byId = pro("grant", "--account", "acc_m", ...local());
    assert.equal(byId.status, 0, byId.stderr);
    assert.equal(rows("--account", "acc_m").length, 1);
    assert.match(pro("grant", "--account", "acc_none", ...local()).stderr, /no such account/);
    assert.match((await proGitHub("grant", "--github", other.login, ...local())).stderr, /no such account for this GitHub user/);

    sql("INSERT INTO account_emails (email_norm, account_id, verified_at, is_primary) VALUES ('leaving@example.com', 'acc_l', 1, 1)");
    sql("UPDATE accounts SET deleted_at = 1 WHERE id = 'acc_l'");
    const before = sql("SELECT * FROM entitlements");
    assert.match((await proGitHub("grant", "--github", "octo-renamed", ...local())).stderr, /no such account for this GitHub user/);
    assert.match(pro("grant", "--email", "leaving@example.com", ...local()).stderr, /no such verified account email/);
    assert.deepEqual(sql("SELECT * FROM entitlements"), before);
  });
});

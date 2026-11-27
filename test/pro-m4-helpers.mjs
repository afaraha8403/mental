import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { gitEnv, git, tempDir } from "./helpers.mjs";
import { enroll, startTeam } from "./pro-team-helpers.mjs";
import { serverRecords } from "./pro-concept-helpers.mjs";
import { envelope } from "./pro-helpers.mjs";

/** A team of three (Ali, Paul, Sam), everyone joined and synced once. */
export async function m4Team() {
  const team = await startTeam();
  const { ali, paul, sam } = team.devices;
  for (const d of [ali, paul, sam]) await enroll(team, d);
  for (const d of [ali, paul, sam]) {
    d.gitRun = (args) => git(d.root, args, d.home);
    /** Publishes this person's presence the way the CLI does after a command. */
    d.publish = async () => {
      const r = await d.run(["sync", "--background", "--json"]);
      assert.equal(r.status, 0, r.stderr + r.stdout);
      return r;
    };
    /** Pulls everyone's records into this person's overlay (foreground sync). */
    d.pull = async () => {
      const r = await d.sync();
      assert.equal(r.status, 0, JSON.stringify(r));
      return r.data;
    };
    d.focus = async (task, flags = [], extraEnv) => {
      const r = await d.run(["focus", task, ...flags, "--json"], extraEnv);
      assert.equal(r.status, 0, r.stderr + r.stdout);
      return envelope(r).data;
    };
    d.cmd = async (args, extraEnv) => {
      const r = await d.run([...args, "--json"], extraEnv);
      return { r, out: r.stdout.trim().startsWith("{") ? envelope(r) : null };
    };
    /** `presence` records of one person on the fake server. */
    d.presenceOnServer = (who = d) => serverRecords(team.fake, team.pid).filter((r) => r.kind === "presence" && !r.deleted && r.author_id === who.account);
  }
  return { ...team, ali, paul, sam, requestCount: () => team.fake.state.log.length };
}

/** Presence body a record carries, parsed. */
export const presenceBody = (rec) => JSON.parse(rec.body);

/** Rewrites the stored time of a teammate's presence in `viewer`'s overlay (the server's stamp). */
export function ageOverlayPresence(viewer, who, ageMs) {
  const dir = viewer.overlay(who);
  const files = [join(dir, "presence.json"), ...(existsSync(join(dir, "presence")) ? readdirSync(join(dir, "presence")).map((n) => join(dir, "presence", n)) : [])].filter((f) => existsSync(f));
  for (const file of files) {
    const j = JSON.parse(readFileSync(file, "utf8"));
    j.at = Date.now() - ageMs;
    writeFileSync(file, JSON.stringify(j));
  }
}

/**
 * A real remote with a teammate's commit: a bare repo, `viewer`'s repo pushes `main` to it as
 * remote `upstream`, a second clone commits as another author and pushes, and the viewer fetches.
 * The commit therefore exists only as `refs/remotes/upstream/...` in the viewer's repo.
 * @returns {{ bare: string, clone: string }}
 */
export function plantTeammateCommit(viewer, { branch = "main", file = "bin/lib/restore.mjs", subject = "Rework restore merge", authorName = "Sam Teammate", authorEmail = "sam@example.com", content = "export const x = 1;\n", date = null } = {}) {
  // One bare remote per viewer; a second plant in the same test adds another teammate commit to it.
  if (!viewer.bare) {
    viewer.bare = join(tempDir("mental-bare-"), "origin.git");
    mkdirSync(viewer.bare, { recursive: true });
    const init = spawnSync("git", ["init", "--bare", "-b", "main", viewer.bare], { env: gitEnv(viewer.home), encoding: "utf8" });
    assert.equal(init.status, 0, init.stderr);
    viewer.gitRun(["remote", "add", "upstream", viewer.bare]);
    viewer.gitRun(["push", "upstream", "main"]);
  }
  const bare = viewer.bare;
  const clone = join(tempDir("mental-clone-"), "clone");
  const env = { ...gitEnv(viewer.home), GIT_AUTHOR_NAME: authorName, GIT_AUTHOR_EMAIL: authorEmail, GIT_COMMITTER_NAME: authorName, GIT_COMMITTER_EMAIL: authorEmail, ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) };
  const run = (args, cwd = clone) => {
    const r = spawnSync("git", ["-C", cwd, ...args], { env, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  };
  const c = spawnSync("git", ["clone", bare, clone], { env, encoding: "utf8" });
  assert.equal(c.status, 0, c.stderr);
  if (branch !== "main") run(["checkout", "-b", branch]);
  mkdirSync(join(clone, ...file.split("/").slice(0, -1)), { recursive: true });
  writeFileSync(join(clone, ...file.split("/")), content);
  run(["add", "-A"]);
  run(["commit", "-m", subject]);
  run(["push", "origin", branch]);
  viewer.gitRun(["fetch", "upstream"]);
  return { bare, clone };
}

/** Writes a file in a person's repo and commits it, so a later edit shows as a modified tracked path. */
export function commitFile(dev, rel, content = "v1\n", message = `add ${rel}`) {
  const abs = join(dev.root, ...rel.split("/"));
  mkdirSync(join(abs, ".."), { recursive: true });
  writeFileSync(abs, content);
  dev.gitRun(["add", rel]);
  dev.gitRun(["commit", "-m", message]);
  return abs;
}

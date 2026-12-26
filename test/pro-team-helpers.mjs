import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { startFakeProServer } from "./fixtures/fake-pro-server.mjs";
import { conceptDevice } from "./pro-concept-helpers.mjs";

/** Origin of the shared test repo, as git has it and as the server stores it. */
export const ORIGIN_GIT = "git@github.com:afaraha8403/mental.git";
export const ORIGIN_NORM = "github.com/afaraha8403/mental";
/** Account id of a test person. */
export const accountId = (name) => `acc_${name.padEnd(20, "0")}`;
export const SCALE = { MENTAL_PRO_POLL_SCALE: "0.02" };

/** Every file below `dir` as a sorted array of POSIX-relative paths. */
export function walkFiles(dir) {
  const out = [];
  const walk = (abs, rel) => {
    let entries = [];
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const next = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(abs, e.name), next);
      else out.push(next);
    }
  };
  walk(dir, "");
  return out.sort();
}

/** A computer of a team member: a `conceptDevice` that also knows its project, its copies of the others' notes and its hops. */
function teamDevice(fake, name) {
  const dev = conceptDevice(fake, {}, accountId(name));
  dev.name = name;
  dev.account = accountId(name);
  dev.binding = () => JSON.parse(readFileSync(join(dev.home, ".mental", "bindings.json"), "utf8")).bindings.find((b) => b.id === dev.id);
  Object.defineProperty(dev, "pid", { get: () => dev.binding()?.serverProjectId });
  Object.defineProperty(dev, "projectDir", { get: () => join(dev.home, ".cache", "mental", "pro", dev.pid) });
  dev.overlay = (who) => join(dev.projectDir, "peers", who.account ?? who);
  dev.overlayFiles = (who) => walkFiles(dev.overlay(who));
  dev.teamInfo = () => JSON.parse(readFileSync(join(dev.projectDir, "team.json"), "utf8"));
  dev.hop = async (title) => {
    const r = await dev.run(["journal", "--title", title, "--resume", "next", "--json"]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
  };
  /** A sync that must work. Returns its data. */
  dev.ok = async (flags = []) => {
    const r = await dev.sync(flags);
    assert.equal(r.ok, true, `${name}: ${JSON.stringify(r)}`);
    return r.data;
  };
  return dev;
}

/**
 * A fake server with a team sync for the test repository, and a computer per person (same origin, own home). Each
 * person has a project of their own. Nobody has synced or joined yet: call `enroll`.
 * @param {string[]} [names]
 * @param {object} [fakeOpts]
 */
export async function startTeam(names = ["ali", "paul", "sam"], fakeOpts = {}) {
  const fake = await startFakeProServer(fakeOpts);
  const sync = fake.startTeam(ORIGIN_NORM);
  /** @type {Record<string, ReturnType<typeof teamDevice>>} */
  const devices = {};
  for (const name of names) {
    fake.state.proAccounts.add(accountId(name));
    devices[name] = teamDevice(fake, name);
  }
  return {
    fake, sync, devices, close: () => fake.close(),
    /** What the others can read of this person: key to record. */
    shared: (dev) => fake.teamNotes(sync, dev.account),
    /** The keys of the notes and hops that this person shares, without presence. */
    sharedKeys: (dev) => Object.values(fake.teamNotes(sync, dev.account)).filter((r) => r.kind !== "presence").map((r) => r.key).sort(),
    /** Another computer of the same person. It has not synced yet. */
    secondComputer: (dev) => teamDevice(fake, dev.name),
  };
}

/** A person syncs, joins on the dashboard and syncs again, so that this computer knows of the join. */
export async function enroll(team, dev) {
  await dev.ok();
  team.fake.join(team.sync, dev.account, dev.name);
  return dev.ok();
}

/**
 * Enrolls every device in order. On a failure it closes the team's server before it rethrows,
 * because the caller never receives the team to close it, and an open server keeps the test file alive.
 */
export async function enrollAll(team, devices) {
  try {
    for (const d of devices) await enroll(team, d);
  } catch (err) {
    await team.close();
    throw err;
  }
}

/** A team in which everyone has joined. The people are also fields of the result. */
export async function enrolled(names = ["ali", "paul", "sam"], fakeOpts = {}) {
  const team = await startTeam(names, fakeOpts);
  await enrollAll(team, Object.values(team.devices));
  return { ...team, ...team.devices };
}

/** The dashboard's approval of a device code, as a browser sends it. */
export const approveInBrowser = (fake, session, userCode) =>
  fetch(`${fake.url}/v1/dash/device/approve`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: `__Host-mtl_ses=${session}`, origin: fake.url },
    body: JSON.stringify({ user_code: userCode }),
  });

export const readIf = (path) => (existsSync(path) ? readFileSync(path, "utf8") : null);

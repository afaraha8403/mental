import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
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

/**
 * A fake server with one team project and a device per person (same repo origin, own home).
 * Nobody is bound yet: call `enroll`.
 * @param {string[]} [names]
 * @param {object} [fakeOpts]
 */
export async function startTeam(names = ["ali", "paul", "sam"], fakeOpts = {}) {
  const fake = await startFakeProServer({ ticketApproveAfterPolls: 2, ...fakeOpts });
  const pid = fake.createTeamProject({ name: "Garde Robe", origins: [ORIGIN_NORM], ownerAccountId: accountId("ali"), ownerHandle: "ali" });
  const team = { fake, pid, devices: {}, close: () => fake.close() };
  for (const name of names) {
    const dev = conceptDevice(fake, {}, accountId(name));
    dev.name = name;
    dev.account = accountId(name);
    dev.projectDir = join(dev.home, ".cache", "mental", "pro", pid);
    dev.overlay = (who) => join(dev.projectDir, "peers", who.account ?? who);
    dev.overlayFiles = (who) => walkFiles(dev.overlay(who));
    dev.binding = () => JSON.parse(readFileSync(join(dev.home, ".mental", "bindings.json"), "utf8")).bindings.find((b) => b.id === dev.id);
    dev.hop = async (title) => {
      const r = await dev.run(["journal", "--title", title, "--resume", "next", "--json"]);
      assert.equal(r.status, 0, r.stderr + r.stdout);
    };
    team.devices[name] = dev;
  }
  return team;
}

/** Admits a person to the team project and runs `mental join --yes` for them. Returns the CLI envelope. */
export async function enroll(team, dev, handle = dev.name) {
  team.fake.addMember(team.pid, dev.account, handle);
  const ticket = team.fake.createJoinTicket({ accountId: dev.account, projectId: team.pid });
  const r = await dev.run(["join", ticket, "--yes", "--json"]);
  assert.equal(r.status, 0, `join ${dev.name}: ${r.stderr}${r.stdout}`);
  backdateTeamLink(dev);
  return JSON.parse(r.stdout);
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

/**
 * Moves `teamLinkedAt` two minutes back. Hops carry a heading time with minute precision, and a hop
 * from the minute of linking counts as history, so tests that write a hop right after joining
 * need the cut-off to be in the past. Tests of the cut-off itself do not call this.
 */
export function backdateTeamLink(dev) {
  const file = join(dev.home, ".mental", "bindings.json");
  const data = JSON.parse(readFileSync(file, "utf8"));
  const b = data.bindings.find((x) => x.id === dev.id);
  assert.ok(b?.teamLinkedAt, "join stamped the binding");
  b.teamLinkedAt = new Date(Date.parse(b.teamLinkedAt) - 120_000).toISOString();
  writeFileSync(file, JSON.stringify(data, null, 2));
}

/** The dashboard's approval of a device code, as a browser sends it. */
export const approveInBrowser = (fake, session, userCode) =>
  fetch(`${fake.url}/v1/dash/device/approve`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: `__Host-mtl_ses=${session}`, origin: fake.url },
    body: JSON.stringify({ user_code: userCode }),
  });

export const readIf = (path) => (existsSync(path) ? readFileSync(path, "utf8") : null);

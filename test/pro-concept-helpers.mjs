import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { syncDbPath } from "../bin/lib/index.mjs";
import { parseFrontmatter } from "../bin/lib/okf.mjs";
import { NO_BG, envelope, loginHome, makeHome, mentalAsync } from "./pro-helpers.mjs";

/** The bundle directories whose files sync. */
export const SYNCED_DIRS = ["decisions", "attention", "notes", "status"];

/** Every file under `dir` as `{ posix-rel: latin1 bytes }`. */
export function readTree(root, dirs) {
  const out = {};
  const walk = (abs, rel) => {
    let entries = [];
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;
      const next = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(join(abs, e.name), next);
      else out[next] = readFileSync(join(abs, e.name)).toString("latin1");
    }
  };
  for (const d of dirs) walk(join(root, d), d);
  return out;
}

/** Records the fake server holds for a project, as an array. */
export const serverRecords = (fake, projectId) => [...(fake.state.spaces.get(projectId)?.records.values() ?? [])];

/** Every change object ever pushed to the fake server. */
export const pushedChanges = (fake) => fake.requests("POST", "/v1/spaces/").flatMap((r) => r.body?.changes ?? []);

/** A hand-written concept file with valid frontmatter. */
export function conceptText({ type = "Note", title, tags = "[t1]", extra = "", body = "Body text." }) {
  return `---\ntype: ${type}\ntitle: ${title}\ndescription: ${title}\ntags: ${tags}\ntimestamp: 2026-03-01T10:00:00.000Z\nstatus: ${type === "Decision" ? "open" : "active"}\n${extra}---\n# ${title}\n\n${body}\n`;
}

/**
 * A logged-in device: its own home and repo on the shared fake server.
 * @param {Awaited<ReturnType<import("./fixtures/fake-pro-server.mjs").startFakeProServer>>} fake
 */
export function conceptDevice(fake, opts = {}, accountId) {
  const h = makeHome(opts);
  h.deviceInfo = loginHome(h.home, fake, accountId);
  const env = (extra = {}) => ({ MENTAL_PRO_SERVER: fake.url, ...NO_BG, ...extra });
  h.run = (args, extra) => mentalAsync(h.home, h.root, args, env(extra));
  h.json = async (args, extra) => envelope(await h.run([...args, "--json"], extra));
  h.sync = async (flags = [], extra) => {
    const r = await h.run(["sync", "--json", ...flags], extra);
    return { ...envelope(r), status: r.status };
  };
  const write = async (cmd, args) => {
    const r = await h.run([cmd, ...args, "--json"]);
    assert.equal(r.status, 0, `${cmd} ${args.join(" ")}: ${r.stderr}${r.stdout}`);
    return envelope(r).data.path;
  };
  h.decide = (title, body = "Because it is simpler.", extra = []) => write("decide", ["--title", title, "--body", body, "--tag", "t1", ...extra]);
  h.attention = (title, kind = "thread", extra = []) => write("attention", ["--title", title, "--kind", kind, "--tag", "t1", ...extra]);
  h.note = (title, body = "A durable fact.", extra = []) => write("note", ["--title", title, "--body", body, "--tag", "t1", ...extra]);
  h.abs = (rel) => join(h.bundle, ...rel.split("/"));
  h.read = (rel) => (existsSync(h.abs(rel)) ? readFileSync(h.abs(rel), "utf8") : null);
  h.put = (rel, text) => {
    mkdirSync(dirname(h.abs(rel)), { recursive: true });
    writeFileSync(h.abs(rel), text);
  };
  h.rm = (rel) => unlinkSync(h.abs(rel));
  // An underived status placeholder is local noise that never syncs, so it is not part of the synced tree.
  h.tree = () => {
    const t = readTree(h.bundle, SYNCED_DIRS);
    if (/^## Now\s*\nNot yet derived\./m.test(t["status/current.md"] ?? "")) delete t["status/current.md"];
    // Sync notices carry `sync: local`: they describe a copy under conflicts/ and never travel.
    for (const [rel, text] of Object.entries(t)) if (/^sync: local\r?$/m.test(text)) delete t[rel];
    return t;
  };
  // Conflict copies only. Files moved aside by a delete from another device are listed by `deleted()`.
  h.conflicts = () => Object.keys(readTree(h.bundle, ["conflicts"])).filter((k) => !k.startsWith("conflicts/deleted/")).sort();
  h.deleted = () => Object.keys(readTree(h.bundle, ["conflicts/deleted"])).sort();
  h.cache = () => syncDbPath(h.home, h.id, { XDG_CACHE_HOME: join(h.home, ".cache") });
  h.dropCache = () => rmSync(h.cache(), { force: true });
  /** Attention items whose title is `Sync conflict: <path>`. */
  h.conflictItems = (path) =>
    Object.entries(readTree(h.bundle, ["attention"]))
      .map(([rel, text]) => ({ rel, ...parseFrontmatter(Buffer.from(text, "latin1").toString("utf8")) }))
      .filter((f) => f.data.title === `Sync conflict: ${path}`);
  return h;
}

/** `{ key: visibility }` of the live records the fake holds. */
export const visibilityByKey = (fake, projectId) =>
  Object.fromEntries(serverRecords(fake, projectId).filter((r) => !r.deleted).map((r) => [r.key, r.visibility]));

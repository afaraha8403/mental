/** One project in several clones on one computer, for the tests that watch where its records go. */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { stringifyFrontmatter } from "../bin/lib/okf.mjs";
import { initRepo, mental } from "./helpers.mjs";

export const ORIGIN = "git@github.com:acme/shop.git";
export const RESUME = "Continue in src/pay.ts — open loops: none";

export function ok(r) {
  assert.equal(r.status, 0, r.stderr || r.stdout);
  return JSON.parse(r.stdout).data;
}

export function err(r) {
  assert.notEqual(r.status, 0, r.stdout);
  return JSON.parse(r.stdout).error;
}

/** A clone in which `.mental` is ignored, with its commands. */
export function clone(home, name, origin = ORIGIN) {
  const { root } = initRepo(home, { origin, name });
  mental(home, root, ["doctor", "--fix-ignore", "--json"]);
  return { root, local: join(root, ".mental"), m: (...args) => mental(home, root, [...args, "--json"]) };
}

export const slice = (home, id) => join(home, ".mental", "projects", id);
export const titles = (m) => ok(m("list", "--all")).items.filter((x) => x.type !== "Journal").map((x) => x.title).sort();
export const note = (m, title, body = "Text.") => ok(m("note", "--title", title, "--tag", "demo", "--body", body));

export function put(root, rel, text) {
  const file = join(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}
export const noteText = (title, body, timestamp = "2026-10-01T00:00:00.000Z") =>
  stringifyFrontmatter({ type: "Note", title, tags: ["demo"], timestamp, status: "active" }, `# ${title}\n\n${body}\n`);

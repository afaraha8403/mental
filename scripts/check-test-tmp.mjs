#!/usr/bin/env node
// Runs the root test suite with an isolated TMPDIR and fails if any entry is left behind.
// Usage: node scripts/check-test-tmp.mjs [--keep]   (--keep leaves the isolated dir for inspection)
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const keep = process.argv.includes("--keep");
const isolated = mkdtempSync(join(tmpdir(), "mental-tmp-hygiene-"));

const run = spawnSync(process.execPath, ["--test", ...readdirSync(join(root, "test")).filter((f) => f.endsWith(".test.mjs")).map((f) => join("test", f))], {
  cwd: root,
  stdio: "inherit",
  shell: false,
  env: { ...process.env, TMPDIR: isolated, TEMP: isolated, TMP: isolated, MENTAL_SKIP_UPDATE_CHECK: "1" },
});

// node-compile-cache is Node's own module cache, not a test leak.
const left = readdirSync(isolated).filter((e) => e !== "node-compile-cache");
if (!keep) rmSync(isolated, { recursive: true, force: true });

if (run.status !== 0) {
  console.error(`check-test-tmp: test run failed (status ${run.status})`);
  process.exit(run.status ?? 1);
}
if (left.length) {
  console.error(`check-test-tmp: ${left.length} leftover entries in the isolated temp dir:\n${left.slice(0, 20).join("\n")}`);
  process.exit(1);
}
console.log("check-test-tmp: ok, zero leftover temp entries");

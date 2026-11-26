import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gitEnv, initRepo, mental, tempHome } from "./helpers.mjs";

const GUARD = pathToFileURL(fileURLToPath(new URL("./fixtures/no-sockets.mjs", import.meta.url))).href;

function guardEnv(log) {
  return { NODE_OPTIONS: `--import ${GUARD}`, MENTAL_SOCKET_LOG: log, MENTAL_SKIP_UPDATE_CHECK: "1" };
}

function logged(log) {
  return existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
}

test("socket guard records a fetch attempt and blocks it (positive control)", () => {
  const home = tempHome("mental-sock-ctl-");
  const log = join(home, "sockets.log");
  const r = spawnSync(
    process.execPath,
    ["-e", 'try{fetch("https://example.invalid")}catch{}'],
    { encoding: "utf8", env: { ...gitEnv(home), ...guardEnv(log) } },
  );
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(logged(log), ["fetch"]);
});

test("without pro.json and without a decision-model key, the CLI opens no sockets", () => {
  const home = tempHome("mental-sock-");
  const repo = initRepo(home);
  const log = join(home, "sockets.log");
  const env = guardEnv(log);
  const backupOut = join(home, "bk");
  const runs = [
    ["where"],
    ["heartbeat", "--json"],
    ["status", "--json"],
    ["journal", "--json", "--title", "Offline hop", "--resume", "next"],
    ["decide", "--json", "--title", "Stay offline", "--body", "Free tier opens no sockets.", "--tag", "offline"],
    ["attention", "--json", "--title", "Watch sockets", "--kind", "thread", "--tag", "offline"],
    ["search", "offline", "--json"],
    ["list", "--type", "Decision", "--json"],
    ["doctor", "--json"],
    ["backup", "--json", "--out", backupOut],
  ];
  for (const args of runs) {
    const r = mental(home, repo.root, args, env);
    if (args.includes("--json")) assert.doesNotThrow(() => JSON.parse(r.stdout), `${args.join(" ")}: ${r.stderr}`);
    else assert.equal(r.status, 0, `${args.join(" ")}: ${r.stderr}`);
    assert.doesNotMatch(r.stderr, /socket guard/, `${args.join(" ")} tried a socket`);
    assert.deepEqual(logged(log), [], `${args.join(" ")} opened a socket`);
  }
});

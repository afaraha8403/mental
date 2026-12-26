import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { retryTransient, withFileLock } from "../bin/lib/atomic.mjs";
import { loadBindings } from "../bin/lib/bindings.mjs";
import { peekUpdateNotice, readUpdateCache } from "../bin/lib/update.mjs";
import { gitEnv, tempHome } from "./helpers.mjs";

const failing = (code, times) => {
  let calls = 0;
  const fn = () => {
    calls += 1;
    if (calls <= times) throw Object.assign(new Error(code), { code });
    return calls;
  };
  return { fn, calls: () => calls };
};

test("a file another Windows process holds is tried again, and other errors are not", () => {
  for (const code of ["EPERM", "EACCES", "EBUSY"]) assert.equal(retryTransient(failing(code, 3).fn, { platform: "win32" }), 4);
  const missing = failing("ENOENT", 1);
  assert.throws(() => retryTransient(missing.fn, { platform: "win32" }), { code: "ENOENT" });
  const denied = failing("EPERM", 1);
  assert.throws(() => retryTransient(denied.fn, { platform: "linux" }), { code: "EPERM" });
  assert.deepEqual([missing.calls(), denied.calls()], [1, 1]);
  assert.throws(() => retryTransient(failing("EBUSY", Infinity).fn, { platform: "win32", waitMs: 40 }), { code: "EBUSY" });
});

test("a held lock is given up after the wait, and its owner keeps it", () => {
  const lock = join(tempHome(), "x.lock");
  writeFileSync(lock, "");
  assert.throws(() => withFileLock(lock, () => assert.fail("ran without the lock"), { waitMs: 60 }), { code: "lock" });
  assert.ok(existsSync(lock));
});

test("bindings that exist but cannot be read are an error, not an empty list", { skip: process.platform === "win32" || process.getuid?.() === 0 }, () => {
  const home = tempHome();
  const file = join(home, ".mental", "bindings.json");
  mkdirSync(join(home, ".mental"));
  assert.doesNotThrow(() => loadBindings(home));
  writeFileSync(file, "{}");
  chmodSync(file, 0);
  // Reading this as "no projects" would let the next write replace every binding.
  assert.throws(() => loadBindings(home), { code: "EACCES" });
  chmodSync(file, 0o600);
});

test("one process asks npm for the latest version while the others use what is cached", () => {
  const home = tempHome();
  const env = { ...gitEnv(home), MENTAL_SKIP_UPDATE_CHECK: "" };
  let started = 0;
  const spawn = () => {
    started += 1;
    if (started < 3) peekUpdateNotice({ env, version: "1.0.0", spawn });
    return { status: 0, stdout: "1.2.0\n", stderr: "" };
  };
  const notice = peekUpdateNotice({ env, version: "1.0.0", spawn });
  assert.equal(started, 1);
  assert.equal(notice.latest, "1.2.0");
  assert.equal(readUpdateCache(env).lastFailedAt, null);
});

test("a lock from the future is taken over only when the process that holds it is gone", () => {
  const lock = join(tempHome(), "x.lock");
  const later = new Date(Date.now() + 120_000);
  writeFileSync(lock, String(process.pid));
  utimesSync(lock, later, later);
  assert.throws(() => withFileLock(lock, () => assert.fail("ran without the lock"), { waitMs: 60 }), { code: "lock" });

  const gone = spawnSync(process.execPath, ["-e", ""]).pid;
  writeFileSync(lock, String(gone));
  utimesSync(lock, later, later);
  assert.equal(withFileLock(lock, () => "ran", { waitMs: 60 }), "ran");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  clearProCredentials,
  loadProCredentials,
  proCredentialsPath,
  proEnabled,
  saveProCredentials,
} from "../bin/lib/pro.mjs";
import { STRONG_SECRET, redactText, scanForUpload } from "../bin/lib/redact.mjs";
import { initRepo, mental, tempHome } from "./helpers.mjs";

const TOKEN = `mtl_dev_${"aB3".repeat(10)}xy`;
const good = { server: "https://api.getmental.dev", deviceId: "dev_1", token: TOKEN };

function parseOk(r, label) {
  assert.equal(r.status, 0, `${label} failed: ${r.stderr || r.stdout}`);
  return JSON.parse(r.stdout).data;
}

function walk(root) {
  const out = [];
  const go = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, e.name);
      if (e.isDirectory()) go(abs);
      else out.push(abs);
    }
  };
  go(root);
  return out;
}

test("pro credentials round-trip, are owner-only, and clear", () => {
  const home = tempHome("mental-pro-");
  assert.equal(proEnabled(home), false);
  const saved = saveProCredentials(home, good);
  assert.equal(saved.path, proCredentialsPath(home));
  if (process.platform !== "win32") {
    assert.equal(saved.aclApplied, null);
    assert.equal(statSync(saved.path).mode & 0o777, 0o600);
  }
  const loaded = loadProCredentials(home);
  assert.ok(Date.now() - loaded.rotatedAt < 60_000, "a saved token starts its rotation clock");
  assert.deepEqual({ ...loaded, rotatedAt: undefined }, { ...good, rotatedAt: undefined });
  assert.equal(proEnabled(home), true);
  assert.equal(clearProCredentials(home), true);
  assert.equal(clearProCredentials(home), false);
  assert.equal(loadProCredentials(home), null);
});

test("invalid credentials are refused on save and read as null on load", () => {
  const home = tempHome("mental-pro-bad-");
  const bad = [
    { ...good, token: "mtl_inv_" + "a".repeat(32) },
    { ...good, token: "mtl_dev_short" },
    { ...good, token: `${TOKEN}extra` },
    { ...good, server: "http://api.getmental.dev" },
    { ...good, server: "ftp://127.0.0.1" },
    { ...good, server: "not a url" },
    { ...good, deviceId: "" },
    { ...good, deviceId: "d".repeat(65) },
    null,
  ];
  for (const creds of bad) {
    assert.throws(() => saveProCredentials(home, creds), /Invalid Mental Pro credentials/);
    assert.equal(existsSync(proCredentialsPath(home)), false);
  }
  for (const creds of bad.filter(Boolean)) {
    mkdirSync(join(home, ".mental"), { recursive: true });
    writeFileSync(proCredentialsPath(home), JSON.stringify(creds));
    assert.equal(loadProCredentials(home), null, JSON.stringify(creds));
  }
  writeFileSync(proCredentialsPath(home), "{not json");
  assert.equal(loadProCredentials(home), null);
});

test("http is accepted only for loopback hosts", () => {
  const home = tempHome("mental-pro-loop-");
  for (const server of ["http://127.0.0.1:8787", "http://localhost:8787", "http://[::1]:8787"]) {
    saveProCredentials(home, { ...good, server });
    assert.equal(loadProCredentials(home)?.server, server);
  }
});

test("redactText redacts Mental Pro tokens and STRONG_SECRET matches them", () => {
  for (const prefix of ["dev", "dvc", "lnk", "ses", "inv", "join", "rec"]) {
    const t = `mtl_${prefix}_${"Zz9".repeat(10)}ab`;
    const r = redactText(`token ${t} end`);
    assert.ok(r.kinds.includes("mental-token"), prefix);
    assert.equal(r.text.includes(t), false);
    assert.ok(STRONG_SECRET.test(t));
  }
  assert.equal(STRONG_SECRET.test("mtl_dev_tooshort"), false);
});

test("redactText leaves home paths and invite links alone; scanForUpload flags them", () => {
  const text = "see /home/ali/work/x and https://app.getmental.dev/join/abc and C:\\Users\\Ali\\x";
  const r = redactText(text);
  assert.equal(r.text, text);
  assert.deepEqual(r.kinds, []);
  const scan = scanForUpload(text);
  assert.equal(scan.hit, true);
  assert.deepEqual(scan.kinds.sort(), ["home-path", "invite-link"]);
});

test("scanForUpload home-path rules", () => {
  const hits = ["/home/ali/x", "at /Users/bob/code", "/root/.ssh", "C:\\Users\\Al\\d", "d:/users/al/d", "x=/home/a/b"];
  for (const h of hits) assert.deepEqual(scanForUpload(h).kinds, ["home-path"], h);
  const misses = ["src/lib/a.mjs", "~/notes/a.md", "/usr/local/bin/node", "/etc/hosts", "see /var/log", "/home", "https://example.com/home/ali/x"];
  for (const m of misses) assert.deepEqual(scanForUpload(m), { hit: false, kinds: [] }, m);
  assert.deepEqual(scanForUpload("https://getmental.dev/join/t0k").kinds, ["invite-link"]);
});

test("scanForUpload unions redaction kinds, env values, and tokens without changing text", () => {
  const input = `${TOKEN} sekret-value-123 /home/ali/x`;
  const scan = scanForUpload(input, { envValues: ["sekret-value-123"] });
  assert.deepEqual(scan.kinds.sort(), ["env", "home-path", "mental-token"]);
  assert.deepEqual(scanForUpload("plain prose"), { hit: false, kinds: [] });
});

test("pro.json never travels in backup or share packs", () => {
  const home = tempHome("mental-pro-pack-");
  const repo = initRepo(home);
  parseOk(mental(home, repo.root, ["journal", "--json", "--title", "Hop", "--resume", "next"]), "journal");
  saveProCredentials(home, good);
  const backup = join(home, "bk");
  parseOk(mental(home, repo.root, ["backup", "--json", "--out", backup]), "backup");
  const share = join(home, "sh");
  parseOk(mental(home, repo.root, ["handoff", "--json", "--title", "Share", "--resume", "next", "--share", share]), "share");
  for (const root of [backup, share]) {
    const files = walk(root);
    assert.ok(files.length > 0);
    for (const f of files) {
      assert.notEqual(f.split(/[\\/]/).pop(), "pro.json");
      assert.equal(readFileSync(f).includes("mtl_dev_"), false, f);
    }
  }
});

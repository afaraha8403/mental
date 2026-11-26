import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadEnvSecretValues, redactText, scanForUpload } from "../bin/lib/redact.mjs";
import { tempHome } from "./helpers.mjs";

const SHA40 = "73ab4d2643e53d8f88dae28709ecf32948bc2b14";
const SHA64 = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";

/** Every shape the M1 audit found missing by the upload scan. */
const HITS = {
  "aws secret with slashes": "key wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY used",
  "64-hex secret": `signing key ${SHA64}`,
  "40-hex with no git context": `deploy key ${SHA40}`,
  "all-letter passphrase after 'token is'": "token is abcdefghijklmnopqrstuvwxyzabcdefghij",
  "password is X": "the db password is hunter2hunter2",
  "api key: X": "api key: AbCd1234efgh",
  "token=X": "curl with token=abc123XYZ789 worked",
  "secret = X": "set secret = s3cr3t-value here",
  "password: X quoted": 'config says password: "p4ssw0rd!"',
  "postgres url, slash in password": "postgres://admin:pa/ss1234@db.internal/x",
  "https url with userinfo password": "https://deploy:Sup3rSecret@git.example.com/repo.git",
  "uuid after key": "key 3f2b8c1e-9a4d-4e7b-8c3a-1d2e3f4a5b6c",
  "wsl home": "edited /mnt/c/Users/alifarahat/Documents/app.ts",
  "wsl home no trailing slash": "cd /mnt/d/Users/alifarahat now",
  "home without trailing slash": "cd /home/alifarahat then",
  "home at end of line": "path is /home/alifarahat",
  "var/home": "in /var/home/alifarahat/code/x",
  "macos Users without trailing slash": "open /Users/alifarahat now",
  "macos volumes": "/Volumes/AliSSD/work/secret-client/x.ts",
  "windows home": "C:\\Users\\alifarahat\\work",
  "truncated PEM header": "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAxxxxxxxxxxxxxxxx",
};

/** Ordinary journal text that must still sync. */
const NON_HITS = {
  "Head: line with a 40-hex git SHA": `Head: ${SHA40}`,
  "commit <sha> in prose": `fixed in commit ${SHA40} on main`,
  "short sha": "see 73ab4d2 for details",
  "uuid project id in prose": "Project 3f2b8c1e-9a4d-4e7b-8c3a-1d2e3f4a5b6c is bound here",
  "repo-relative path": "edited bin/lib/pro-sync.mjs and test/fixtures/fake-pro-server.mjs",
  "long repo path with digits": "see test/fixtures/UserProfile2Component/index.test.mjs now",
  "tilde path": "keys live in ~/.mental/pro.json",
  "dot path": "ran ./home/alifarahat-less/x",
  "url without userinfo": "see https://example.com/home/page and postgres://admin@db.internal/x",
  "host:port url": "http://localhost:8080/path/to/thing and mail me@example.com",
  "plain prose about tokens": "the token is expired and the password is required; token budget is 4096",
  "heading about tokens": "Token: rotation notes for the token store",
  "api key placeholder": "api key: <your-key-here> and secret=${SECRET} and token: process.env.TOKEN",
  "path-shaped value": "secret: docs/guides/setup.md",
  "the word home": "go to /home and then /Users page; Volumes are loud",
  "email and internal hostname": "mail ali@example.com about client-acme.internal",
};

for (const [name, text] of Object.entries(HITS)) {
  test(`scanForUpload hits: ${name}`, () => {
    const r = scanForUpload(text);
    assert.equal(r.hit, true, JSON.stringify(text));
    assert.ok(r.kinds.length > 0);
  });
}

for (const [name, text] of Object.entries(NON_HITS)) {
  test(`scanForUpload does not hold: ${name}`, () => {
    assert.deepEqual(scanForUpload(text), { hit: false, kinds: [] }, JSON.stringify(text));
  });
}

test("redactText (local writes) is unchanged by the upload-only checks", () => {
  for (const text of ["cd /home/alifarahat then", "the db password is hunter2hunter2", `signing key ${SHA64}`, "key wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY used", "/mnt/c/Users/x/y"]) {
    assert.deepEqual(redactText(text), { text, kinds: [] }, text);
  }
});

test("loadEnvSecretValues: inline comments and nested .env files are loaded; examples are not", () => {
  const root = tempHome("mental-env-");
  writeFileSync(join(root, ".env"), "export API=\"quoted-secret-1\"\nTOKEN=plain-secret-22 # prod token\n# COMMENT=skipme-value-1\nSHORT=abc\n");
  writeFileSync(join(root, ".env.example"), "EXAMPLE=example-value-99\n");
  mkdirSync(join(root, "apps", "web"), { recursive: true });
  writeFileSync(join(root, "apps", "web", ".env.local"), "DB=nested-secret-333\n");
  mkdirSync(join(root, "node_modules", "x"), { recursive: true });
  writeFileSync(join(root, "node_modules", "x", ".env"), "NM=node-modules-secret-4\n");
  const values = loadEnvSecretValues(root);
  for (const v of ["quoted-secret-1", "plain-secret-22", "nested-secret-333"]) assert.ok(values.includes(v), v);
  for (const v of ["example-value-99", "node-modules-secret-4", "skipme-value-1", "abc"]) assert.ok(!values.includes(v), v);
  assert.equal(scanForUpload("deployed with plain-secret-22 today", { envValues: values }).hit, true);
});

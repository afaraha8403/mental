import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { findRepoIcon } from "../bin/lib/pro-icon.mjs";
import { startFakeProServer } from "./fixtures/fake-pro-server.mjs";
import { gitEnv } from "./helpers.mjs";
import { NO_BG, envelope, loginHome, makeHome, mentalAsync } from "./pro-helpers.mjs";

const svg = (w, h, note = "") => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}"><!-- ${note} --><circle r="4"/></svg>`;
const png = (w, h) => {
  const b = Buffer.alloc(40);
  Buffer.from("89504e470d0a1a0a", "hex").copy(b);
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
};

function repo(files) {
  const h = makeHome();
  const env = gitEnv(h.home);
  h.add = (more) => {
    for (const [path, data] of Object.entries(more)) {
      mkdirSync(dirname(join(h.root, path)), { recursive: true });
      writeFileSync(join(h.root, path), data);
    }
    execFileSync("git", ["-C", h.root, "add", "-A"], { env });
  };
  h.add(files);
  h.find = () => findRepoIcon(h.root, env)?.path ?? null;
  return h;
}

test("the icon nearest to the root wins, and what is no square icon is left out", () => {
  const h = repo({
    "test/fixtures/icon.svg": svg(1, 1),
    "node_modules/x/icon.png": png(64, 64),
    "logo.svg": svg(400, 80),
    "assets/logo.png": png(512, 200),
    "favicon.png": png(16, 16),
    "src/lexicon.svg": svg(1, 1),
    "web/public/favicon.svg": svg(32, 32),
  });
  assert.equal(h.find(), "web/public/favicon.svg");
  h.add({ "assets/favicon.ico": Buffer.from("0000010001", "hex"), "assets/icon.png": "not a picture" });
  assert.equal(h.find(), "assets/favicon.ico");
  h.add({ "assets/Icon.svg": svg(24, 24) });
  assert.equal(h.find(), "assets/Icon.svg");
});

test("only a tracked, small and real file is read", () => {
  const h = repo({ "readme.txt": "x" });
  writeFileSync(join(h.home, "secret.svg"), svg(8, 8));
  symlinkSync(join(h.home, "secret.svg"), join(h.root, "icon.svg"));
  h.add({ "public/icon.svg": svg(8, 8, "x".repeat(200_000)) });
  assert.equal(h.find(), null, "a link and a large file");
  writeFileSync(join(h.root, "favicon.svg"), svg(8, 8));
  assert.equal(h.find(), null, "an untracked file");
});

test("mental sync sends the picture once, again when it changes, and removes it when it goes", async () => {
  const fake = await startFakeProServer();
  try {
    const h = repo({ "public/favicon.svg": svg(32, 32) });
    loginHome(h.home, fake);
    const sync = async () => envelope(await mentalAsync(h.home, h.root, ["sync", "--json"], { MENTAL_PRO_SERVER: fake.url, ...NO_BG }));
    const stored = () => [...fake.state.projects.values()][0].icon;
    const sends = () => fake.requests("PUT").length;

    assert.equal((await sync()).data.icon, "public/favicon.svg");
    assert.equal(Buffer.from(stored(), "base64").toString(), svg(32, 32));
    assert.equal((await sync()).data.icon, undefined);
    assert.equal(sends(), 1);

    h.add({ "public/favicon.svg": svg(48, 48) });
    await sync();
    assert.equal(Buffer.from(stored(), "base64").toString(), svg(48, 48));

    rmSync(join(h.root, "public/favicon.svg"));
    await sync();
    assert.equal(stored(), null);
    assert.equal(sends(), 3);
  } finally {
    await fake.close();
  }
});

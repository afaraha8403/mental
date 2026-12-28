/** No stop, no second command and no damaged folder makes a backup or a restore lose records without a word. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { CLI, git, gitEnv, mental, tempHome } from "./helpers.mjs";
import { clone, err, note, ok, slice, titles } from "./stores-helpers.mjs";

const noChmod = { skip: process.platform === "win32" || process.getuid?.() === 0 };
const REPLACE = ["--replace", "--confirm", "REPLACE"];

/** Runs the CLI from a folder outside every project. */
function plainIn(home) {
  const plain = join(home, "plain");
  mkdirSync(plain, { recursive: true });
  return (...args) => mental(home, plain, [...args, "--json"]);
}

/** Runs the CLI with code that wraps its file operations, to stop it or to let something happen at an exact moment. */
function hooked(home, cwd, args, code) {
  const file = join(home, "hook.mjs");
  writeFileSync(file, `import fs from "node:fs";\nimport { syncBuiltinESMExports } from "node:module";\nimport { spawnSync } from "node:child_process";\n${code}\nsyncBuiltinESMExports();\n`);
  return spawnSync(process.execPath, ["--import", pathToFileURL(file).href, CLI, ...args, "--json"], { cwd, env: gitEnv(home), encoding: "utf8" });
}

const packedNotes = (out) => (existsSync(out) ? readdirSync(out, { recursive: true }).map(String).filter((f) => /slices.*notes.*\.md$/.test(f)).map((f) => f.split(/[/\\]/).pop()) : []);

test("a backup that lost its folder to another one leaves the folder alone", () => {
  const home = tempHome();
  const a = clone(home, "a");
  note(a.m, "Seed");
  const out = join(home, "backup");
  ok(a.m("backup", "--out", out));

  // Another computer took the lock over, and made its own backup, while this one was at work.
  const r = hooked(
    home,
    a.root,
    ["backup", "--out", out],
    `const write = fs.writeFileSync;
    fs.writeFileSync = (file, ...rest) => {
      write(file, ...rest);
      if (!/mental-new-backup.backup\\.json$/.test(String(file))) return;
      write(${JSON.stringify(join(out, ".mental-backup.lock"))}, "1 another-computer");
      fs.rmSync(${JSON.stringify(join(out, ".mental-new-backup"))}, { recursive: true });
    };`,
  );

  assert.equal(err(r).code, "busy");
  assert.deepEqual(packedNotes(out), ["seed.md"]);
  assert.ok(existsSync(join(out, "backup.json")));
  assert.equal(readFileSync(join(out, ".mental-backup.lock"), "utf8"), "1 another-computer");
  assert.equal(err(a.m("backup", "--out", out)).code, "busy");
});

test("a second backup does not take the folder from one that took it over from a stopped one", () => {
  const home = tempHome();
  const a = clone(home, "a");
  note(a.m, "Seed");
  const out = join(home, "backup");
  ok(a.m("backup", "--out", out));
  const lock = join(out, ".mental-backup.lock");
  writeFileSync(lock, "999999999");

  // Between the look at the stopped owner and the removal of its lock, a second backup tries the same.
  const second = join(home, "second.json");
  const r = hooked(
    home,
    a.root,
    ["backup", "--out", out],
    `const kill = process.kill.bind(process);
    let done = false;
    process.kill = (pid, signal) => {
      if (!done && Number(pid) === 999999999) {
        done = true;
        const r = spawnSync(process.execPath, [${JSON.stringify(CLI)}, "backup", "--out", ${JSON.stringify(out)}, "--json"], { cwd: ${JSON.stringify(a.root)}, env: { ...process.env, NODE_OPTIONS: "" }, encoding: "utf8" });
        fs.writeFileSync(${JSON.stringify(second)}, r.stdout);
      }
      return kill(pid, signal);
    };`,
  );

  ok(r);
  assert.equal(JSON.parse(readFileSync(second, "utf8")).error?.code, "busy");
  assert.deepEqual(packedNotes(out), ["seed.md"]);
});

test("the age of a lock does not end a backup that still runs", () => {
  const home = tempHome();
  const a = clone(home, "a");
  note(a.m, "Seed");
  const out = join(home, "backup");
  ok(a.m("backup", "--out", out));
  const lock = join(out, ".mental-backup.lock");
  writeFileSync(lock, String(process.pid));
  const r = hooked(home, a.root, ["backup", "--out", out], `const stat = fs.statSync; fs.statSync = (f, ...o) => { const s = stat(f, ...o); if (String(f).endsWith(".mental-backup.lock")) s.mtimeMs -= 700_000; return s; };`);
  const e = err(r);
  assert.equal(e.code, "busy");
  assert.ok(e.message.includes(lock));
});

test("restore --replace refuses a backup with missing or unreadable records", () => {
  const home = tempHome();
  const a = clone(home, "a");
  note(a.m, "First");
  note(a.m, "Second");
  const outside = plainIn(home);
  ok(outside("note", "--title", "Personal note", "--tag", "demo"));
  const { id } = ok(a.m("where"));
  const out = join(home, "backup");
  ok(a.m("backup", "--out", out));
  const notes = join(out, "slices", id, "notes");
  const replace = (...more) => outside("restore", "--from", out, ...REPLACE, ...more);

  if (!noChmod.skip) {
    chmodSync(notes, 0);
    assert.equal(err(replace()).code, "read");
    chmodSync(notes, 0o755);
    chmodSync(join(notes, "first.md"), 0);
    assert.equal(err(replace()).code, "read");
    chmodSync(join(notes, "first.md"), 0o644);
  }
  const first = readFileSync(join(notes, "first.md"));
  truncateSync(join(notes, "first.md"));
  assert.match(err(replace()).message, /not complete.*first\.md/);
  assert.equal(ok(outside("restore", "--from", out)).missing.length, 1);
  assert.deepEqual(readFileSync(join(slice(home, id), "notes", "first.md")), first);
  writeFileSync(join(notes, "first.md"), first);
  ok(replace("--dry-run"));
  rmSync(join(notes, "first.md"));
  writeFileSync(join(notes, "Thumbs.db"), "x");
  assert.match(err(replace()).message, /not complete.*first\.md/);
  assert.match(err(replace("--dry-run")).message, /not complete/);
  assert.deepEqual(titles(a.m), ["First", "Second"]);

  // A backup from Mental 0.17.3 or older does not say how many records it had.
  const manifest = JSON.parse(readFileSync(join(out, "backup.json"), "utf8"));
  delete manifest.personalFiles;
  for (const s of manifest.slices) delete s.files;
  writeFileSync(join(out, "backup.json"), JSON.stringify(manifest));
  rmSync(notes, { recursive: true });
  assert.match(err(replace()).message, /not complete/);
  assert.deepEqual(titles(a.m), ["First", "Second"]);
  ok(outside("restore", "--from", out));
});

test("a restore from the backup before the last one keeps other backups out of the folder", () => {
  const home = tempHome();
  const a = clone(home, "a");
  note(a.m, "Seed");
  const out = join(home, "backup");
  ok(a.m("backup", "--out", out));
  const previous = join(out, ".mental-previous-backup");
  mkdirSync(previous);
  for (const part of ["backup.json", "slices"]) renameSync(join(out, part), join(previous, part));

  // Another backup into the same folder starts after the check of the manifest.
  const second = join(home, "second.json");
  const r = hooked(
    home,
    a.root,
    ["restore", "--from", previous, ...REPLACE],
    `const read = fs.readFileSync;
    let done = false;
    fs.readFileSync = (file, ...rest) => {
      const text = read(file, ...rest);
      if (!done && /previous-backup.backup\\.json$/.test(String(file))) {
        done = true;
        const r = spawnSync(process.execPath, [${JSON.stringify(CLI)}, "backup", "--out", ${JSON.stringify(out)}, "--json"], { cwd: ${JSON.stringify(a.root)}, env: { ...process.env, NODE_OPTIONS: "" }, encoding: "utf8" });
        fs.writeFileSync(${JSON.stringify(second)}, r.stdout);
      }
      return text;
    };`,
  );

  assert.equal(ok(r).slices[0].removed, 0);
  assert.equal(JSON.parse(readFileSync(second, "utf8")).error?.code, "busy");
  assert.deepEqual(titles(a.m), ["Seed"]);
});

test("a project keeps its own records when its git remote becomes the one of another project", () => {
  const home = tempHome();
  const [a, b] = [clone(home, "a", "git@github.com:acme/a.git"), clone(home, "b", "git@github.com:acme/b.git")];
  for (const [x, title] of [[a, "Of A"], [b, "Of B"]]) {
    ok(x.m("local"));
    note(x.m, title);
  }
  const [idA, idB] = [ok(a.m("where")).id, ok(b.m("where")).id];
  const out = join(home, "backup");
  ok(a.m("backup", "--out", out));
  git(a.root, ["remote", "set-url", "origin", "git@github.com:acme/b.git"], home);

  ok(a.m("restore", "--from", out));

  const where = ok(a.m("where"));
  assert.equal(where.id, idA);
  assert.match(where.reason, new RegExp(`mental remap --to ${idB}`));
  assert.deepEqual([titles(a.m), titles(b.m)], [["Of A"], ["Of B"]]);
  // A new clone of B still finds B.
  assert.equal(ok(clone(home, "c", "git@github.com:acme/b.git").m("status")).id, idB);
  ok(a.m("remap", "--to", idB));
  assert.equal(ok(a.m("where")).id, idB);
});

for (const [name, origins] of [["with git remotes", ["git@github.com:acme/a.git", "git@github.com:acme/b.git"]], ["without git remotes", [null, null]]]) {
  test(`the backup keeps a project whose folder another one took, ${name}`, () => {
    const home = tempHome();
    const [a, b] = [clone(home, "a", origins[0]), clone(home, "b", origins[1])];
    for (const [x, title] of [[a, "Of A"], [b, "Of B"]]) {
      ok(x.m("local"));
      note(x.m, title);
    }
    const { id } = ok(a.m("where"));
    const out = join(home, "backup");
    const outside = plainIn(home);
    ok(outside("backup", "--out", out));
    renameSync(a.root, `${a.root}-away`);
    renameSync(b.root, a.root);
    ok(a.m("status"));

    for (let i = 0; i < 2; i++) assert.deepEqual(ok(outside("backup", "--out", out)).slices.find((s) => s.id === id)?.notRead, [a.root]);

    assert.deepEqual(packedNotes(out).sort(), ["of-a.md", "of-b.md"]);
  });
}

for (const [command, store] of [["split", "local"], ["remap", "local"], ["split", "home"], ["remap", "home"]]) {
  test(`${command} of a clone with a ${store} store that stops at any moment leaves every record in the backup`, () => {
    for (let n = 1; ; n++) {
      const home = tempHome();
      const [a, b] = [clone(home, "a", null), clone(home, "b", null)];
      if (store === "local") ok(a.m("local"));
      note(a.m, "Of A");
      ok(b.m("status"));
      const out = join(home, "backup");
      const outside = plainIn(home);
      ok(outside("backup", "--out", out));

      const r = hooked(
        home,
        a.root,
        command === "split" ? ["split"] : ["remap", "--to", ok(b.m("where")).id],
        `const rename = fs.renameSync;
        let n = 0;
        fs.renameSync = (...args) => {
          rename(...args);
          if (++n === ${n}) process.kill(process.pid, "SIGKILL");
        };`,
      );
      ok(outside("backup", "--out", out));
      assert.ok(packedNotes(out).includes("of-a.md"), `stopped after file ${n}`);
      ok(a.m("status"));
      if (store === "local") assert.deepEqual(titles(a.m), ["Of A"], `stopped after file ${n}`);
      ok(outside("backup", "--out", out));
      assert.ok(packedNotes(out).includes("of-a.md"), `stopped after file ${n}, next backup`);
      if (r.status === 0) {
        assert.ok(n > 2);
        break;
      }
    }
  });
}

test("a backup folder that becomes unreadable after the check deletes nothing", noChmod, () => {
  const home = tempHome();
  const a = clone(home, "a");
  note(a.m, "Seed");
  const { id } = ok(a.m("where"));
  const out = join(home, "backup");
  ok(a.m("backup", "--out", out));
  const r = hooked(
    home,
    a.root,
    ["restore", "--from", out, ...REPLACE],
    `const read = fs.readdirSync;
    let n = 0;
    fs.readdirSync = (dir, ...rest) => {
      if (/backup.slices.*notes$/.test(String(dir)) && ++n > 1) throw Object.assign(new Error("gone"), { code: "EIO", syscall: "scandir", path: String(dir) });
      return read(dir, ...rest);
    };`,
  );
  assert.equal(ok(r).slices[0].removed, 0);
  assert.deepEqual(titles(a.m), ["Seed"], id);
});

test("an abandoned lock without an owner is removed, and every way into a backup folder uses one lock", () => {
  const home = tempHome();
  const a = clone(home, "a");
  note(a.m, "Seed");
  const out = join(home, "backup");
  ok(a.m("backup", "--out", out));
  const lock = join(out, ".mental-backup.lock");
  writeFileSync(lock, "");
  utimesSync(lock, 1000, 1000);
  ok(a.m("backup", "--out", out));

  ok(a.m("backup", "--out", join(home, ".mental-previous-backup")));
  ok(a.m("restore", "--from", join(home, ".mental-previous-backup")));

  if (process.platform === "win32") return;
  renameSync(join(home, ".mental-previous-backup"), join(out, ".mental-previous-backup"));
  symlinkSync(join(out, ".mental-previous-backup"), join(home, "link"));
  writeFileSync(lock, String(process.pid));
  assert.equal(err(a.m("restore", "--from", join(home, "link"))).code, "busy");
});

test("a project that comes back to its folder is in the backup again", () => {
  const home = tempHome();
  const [a, b] = [clone(home, "a", "git@github.com:acme/a.git"), clone(home, "b", "git@github.com:acme/b.git")];
  for (const [x, title] of [[a, "Of A"], [b, "Of B"]]) {
    ok(x.m("local"));
    note(x.m, title);
  }
  const { id } = ok(a.m("where"));
  const out = join(home, "backup");
  ok(a.m("backup", "--out", out));
  renameSync(a.root, `${a.root}-away`);
  renameSync(b.root, a.root);
  ok(a.m("backup", "--out", out));
  renameSync(a.root, b.root);
  renameSync(`${a.root}-away`, a.root);

  const packed = ok(plainIn(home)("backup", "--out", out)).slices.find((s) => s.id === id);

  assert.equal(packed.files >= 1, true);
  assert.deepEqual(readdirSync(join(out, "slices", id, "notes")), ["of-a.md"]);
});

test("a project that moves stays itself when its remote is the one of another project and its old folder is in use", () => {
  const home = tempHome();
  const [a, b] = [clone(home, "a", "git@github.com:acme/a.git"), clone(home, "b", "git@github.com:acme/b.git")];
  for (const [x, title] of [[a, "Of A"], [b, "Of B"]]) {
    ok(x.m("local"));
    note(x.m, title);
  }
  const [idA, idB] = [ok(a.m("where")).id, ok(b.m("where")).id];
  git(a.root, ["remote", "set-url", "origin", "git@github.com:acme/b.git"], home);
  const root = `${a.root}-new`;
  renameSync(a.root, root);
  clone(home, "a", "git@github.com:acme/c.git");
  const moved = (...args) => mental(home, root, [...args, "--json"]);

  const out = join(home, "backup");
  ok(moved("backup", "--out", out));

  assert.equal(ok(moved("where")).id, idA);
  assert.deepEqual(readdirSync(join(out, "slices", idB, "notes")), ["of-b.md"]);
});

test("a read-only copy of a local store stops the backup and makes no projects", noChmod, () => {
  const home = tempHome();
  const a = clone(home, "a", null);
  ok(a.m("local"));
  note(a.m, "Of A");
  const root = join(home, "b");
  cpSync(a.root, root, { recursive: true });
  const b = (...args) => mental(home, root, [...args, "--json"]);
  chmodSync(join(root, ".mental"), 0o555);
  try {
    for (let i = 0; i < 2; i++) assert.equal(err(b("backup", "--out", join(home, "backup"))).code, "store-read-only");
  } finally {
    chmodSync(join(root, ".mental"), 0o755);
  }
  assert.equal(JSON.parse(readFileSync(join(home, ".mental", "bindings.json"), "utf8")).bindings.length, 1);
});

test("a remap of a pinned clone that stops halfway never puts its records into both projects", () => {
  for (let n = 1; ; n++) {
    const home = tempHome();
    const [a, b] = [clone(home, "a", null), clone(home, "b", null)];
    ok(a.m("local"));
    note(a.m, "Of A");
    ok(b.m("status"));
    const [idA, idB] = [ok(a.m("where")).id, ok(b.m("where")).id];
    writeFileSync(join(a.root, ".mental-id"), `${idA}\n`);
    const r = hooked(home, a.root, ["remap", "--to", idB], `const rename = fs.renameSync; let n = 0; fs.renameSync = (...args) => { rename(...args); if (++n === ${n}) process.kill(process.pid, "SIGKILL"); };`);
    const out = join(home, "backup");
    const outside = plainIn(home);
    ok(outside("backup", "--out", out));
    ok(a.m("backup", "--out", out));
    const where = ok(a.m("where")).id;
    const inB = existsSync(join(out, "slices", idB, "notes", "of-a.md"));
    assert.equal(inB, where === idB, `stopped after file ${n}`);
    if (r.status === 0) break;
  }
});

for (const command of ["split", "remap"]) {
  test(`${command} changes nothing when the local store cannot be written`, noChmod, () => {
    const home = tempHome();
    const [a, b] = [clone(home, "a", null), clone(home, "b", null)];
    ok(a.m("local"));
    note(a.m, "Of A");
    ok(b.m("status"));
    const { id } = ok(a.m("where"));
    const bindings = readFileSync(join(home, ".mental", "bindings.json"), "utf8");
    const idB = ok(b.m("where")).id;
    for (const mode of [0o555, 0]) {
      chmodSync(a.local, mode);
      try {
        assert.equal(err(command === "split" ? a.m("split") : a.m("remap", "--to", idB)).code, "store-read-only");
      } finally {
        chmodSync(a.local, 0o755);
      }
      assert.equal(existsSync(join(a.root, ".mental-id")), false);
    }
    assert.deepEqual(JSON.parse(readFileSync(join(home, ".mental", "bindings.json"), "utf8")).bindings.map((x) => [x.id, x.paths]), JSON.parse(bindings).bindings.map((x) => [x.id, x.paths]));
    assert.equal(ok(a.m("where")).id, id);
    const out = join(home, "backup");
    ok(plainIn(home)("backup", "--out", out));
    assert.deepEqual(packedNotes(out), ["of-a.md"]);
  });
}

test("a project folder that cannot be opened stops the backup", noChmod, () => {
  const home = tempHome();
  const a = clone(home, "a");
  note(a.m, "Seed");
  const { id } = ok(a.m("where"));
  const out = join(home, "backup");
  const outside = plainIn(home);
  ok(outside("backup", "--out", out));
  for (const dir of [slice(home, id), join(home, ".mental", "projects")]) {
    chmodSync(dir, 0);
    try {
      assert.equal(err(outside("backup", "--out", out)).code, "read");
    } finally {
      chmodSync(dir, 0o755);
    }
    assert.deepEqual(packedNotes(out), ["seed.md"]);
  }
});

test("a fresh copy of a local store exchanges nothing with the original", () => {
  const home = tempHome();
  const a = clone(home, "a", null);
  ok(a.m("local"));
  note(a.m, "Shared before");
  const { id } = ok(a.m("where"));
  const root = join(home, "b");
  cpSync(a.root, root, { recursive: true });
  const b = (...args) => mental(home, root, [...args, "--json"]);
  note(a.m, "Of A");
  writeFileSync(join(root, ".mental", "notes", "of-b.md"), readFileSync(join(a.local, "notes", "of-a.md"), "utf8").replaceAll("Of A", "Of B"));
  const out = join(home, "backup");

  const { slices } = ok(b("backup", "--out", out));
  ok(b("restore", "--from", out));

  assert.equal(slices.length, 2);
  assert.notEqual(ok(b("where")).id, id);
  assert.deepEqual([titles(a.m), titles(b)], [["Of A", "Shared before"], ["Of B", "Shared before"]]);
  assert.ok(packedNotes(out).includes("of-b.md"));
});

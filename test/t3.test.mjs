import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempHome, initRepo, mental, gitEnv } from "./helpers.mjs";
import { enableMcp, disableMcp, mcpEntry, t3SettingsPath } from "../bin/lib/mcp-hosts.mjs";
import { T3_PROMPT_MAX, t3PromptUrl, t3RepoParam, t3ThreadId, t3ThreadUrl, withoutT3Refs } from "../bin/lib/t3.mjs";

const ENV_ID = "bc948d7d-92bd-489d-b65d-c2311e55e4c7";
const THREAD = "752702df-aab8-46e6-96bc-832f2aa52f8e";

/** A home where T3 Code has run: `~/.t3/userdata` with an environment id. */
function t3Home({ envId = ENV_ID, settings } = {}) {
  const home = tempHome("mental-t3-");
  const userdata = join(home, ".t3", "userdata");
  mkdirSync(userdata, { recursive: true });
  if (envId != null) writeFileSync(join(userdata, "environment-id"), `${envId}\n`);
  if (settings != null) writeFileSync(join(userdata, "settings.json"), settings);
  return { home, userdata };
}

function ok(r) {
  assert.equal(r.status, 0, r.stderr || r.stdout);
  return JSON.parse(r.stdout).data;
}

function journalText(home, repo) {
  const where = ok(mental(home, repo.root, ["where", "--json"]));
  const dir = join(where.root, "journal");
  const day = ok(mental(home, repo.root, ["brief", "--json"])).hops[0].date;
  return readFileSync(join(dir, `${day}.md`), "utf8");
}

test("T3 helpers: thread id, thread link, repo param, prompt link", () => {
  assert.equal(t3ThreadId({ T3CODE_THREAD_ID: ` ${THREAD} ` }), THREAD);
  assert.equal(t3ThreadId({}), null);
  assert.equal(t3ThreadId({ T3CODE_THREAD_ID: "a b" }), null, "whitespace inside is rejected");
  assert.equal(t3ThreadId({ T3CODE_THREAD_ID: "x".repeat(513) }), null);

  assert.equal(t3ThreadUrl(ENV_ID, THREAD), `https://app.t3.codes/threads/${ENV_ID}/${THREAD}`);
  assert.equal(
    t3ThreadUrl(ENV_ID, "thread:delegated-task:a%3Ab"),
    `https://app.t3.codes/threads/${ENV_ID}/thread%3Adelegated-task%3Aa%253Ab`,
    "non-UUID thread ids stay one path segment",
  );

  assert.equal(t3RepoParam("git@github.com:owner/name.git"), "owner/name");
  assert.equal(t3RepoParam("https://github.com/owner/name"), "owner/name");
  assert.equal(t3RepoParam("git@gitlab.com:group/sub/name.git"), "https://gitlab.com/group/sub/name");
  assert.equal(t3RepoParam(null), null);

  const url = new URL(t3PromptUrl({ prompt: "Run `mental brief --json` & go", repo: "owner/name" }));
  assert.equal(url.origin + url.pathname, "https://app.t3.codes/new");
  assert.equal(url.searchParams.get("prompt"), "Run `mental brief --json` & go");
  assert.equal(url.searchParams.get("repo"), "owner/name");
  const long = new URL(t3PromptUrl({ prompt: "y".repeat(T3_PROMPT_MAX + 50) }));
  assert.equal(long.searchParams.get("prompt").length, T3_PROMPT_MAX, "T3 refuses longer drafts, so Mental caps them");
  assert.equal(long.searchParams.has("repo"), false);
});

test("park, journal and handoff inside a T3 thread record a link to that thread", () => {
  const { home } = t3Home();
  const repo = initRepo(home);
  const inT3 = { T3CODE_THREAD_ID: THREAD };
  const link = `https://app.t3.codes/threads/${ENV_ID}/${THREAD}`;

  ok(mental(home, repo.root, ["park", "--resume", "Next: wire the brief", "--via", "claude-code", "--json"], inT3));
  ok(mental(home, repo.root, ["journal", "--title", "Wired", "--resume", "Next: tests", "--via", "claude-code", "--json"], inT3));
  ok(
    mental(home, repo.root, ["handoff", "--title", "Done", "--resume", "Next: ship", "--ref", link, "--via", "claude-code", "--json"], inT3),
  );

  const text = journalText(home, repo);
  assert.equal(text.split(`Ref: ${link}`).length - 1, 3, "one Ref per hop; an explicit --ref of the same link is not doubled");

  const brief = ok(mental(home, repo.root, ["brief", "--json"]));
  assert.deepEqual(brief.lastHop.refs, [link]);
  assert.match(mental(home, repo.root, ["brief"]).stdout, new RegExp(`ref ${link.replace(/[.]/g, "\\.")}`));
});

test("no T3 link outside T3, or when the environment id is missing or malformed", () => {
  for (const envId of [ENV_ID, null, "not-a-uuid"]) {
    const { home } = t3Home({ envId });
    const repo = initRepo(home);
    const extra = envId === ENV_ID ? {} : { T3CODE_THREAD_ID: THREAD };
    ok(mental(home, repo.root, ["park", "--resume", "Next: x", "--via", "cli", "--json"], extra));
    assert.doesNotMatch(journalText(home, repo), /app\.t3\.codes/, `envId=${envId}`);
  }
});

test("T3CODE_HOME moves where Mental looks for the environment id", () => {
  const home = tempHome("mental-t3home-");
  const custom = join(home, "elsewhere");
  mkdirSync(join(custom, "userdata"), { recursive: true });
  writeFileSync(join(custom, "userdata", "environment-id"), ENV_ID);
  const repo = initRepo(home);
  ok(mental(home, repo.root, ["park", "--resume", "Next: x", "--via", "cli", "--json"], { T3CODE_THREAD_ID: THREAD, T3CODE_HOME: custom }));
  assert.match(journalText(home, repo), new RegExp(`Ref: https://app\\.t3\\.codes/threads/${ENV_ID}/${THREAD}`));
});

test("brief adds a T3 resume link only when T3 Code has run on this machine", () => {
  const plain = tempHome("mental-not3-");
  const plainRepo = initRepo(plain);
  ok(mental(plain, plainRepo.root, ["park", "--resume", "Next: x", "--via", "cli", "--json"]));
  const without = ok(mental(plain, plainRepo.root, ["brief", "--json"]));
  assert.equal("t3" in without, false);
  assert.doesNotMatch(mental(plain, plainRepo.root, ["brief"]).stdout, /^T3 /m);

  const { home } = t3Home();
  const repo = initRepo(home, { origin: "git@github.com:owner/name.git" });
  ok(mental(home, repo.root, ["park", "--resume", "Next: secret plan for Acme", "--via", "cli", "--json"]));
  const brief = ok(mental(home, repo.root, ["brief", "--json"]));
  const url = new URL(brief.t3.resumeLink);
  assert.equal(url.origin + url.pathname, "https://app.t3.codes/new");
  assert.equal(url.searchParams.get("repo"), "owner/name");
  assert.match(url.searchParams.get("prompt"), /mental brief --json/);
  assert.doesNotMatch(brief.t3.resumeLink, /Acme|secret/, "the link never carries Mental text to app.t3.codes");
  assert.match(mental(home, repo.root, ["brief"]).stdout, /^T3 {7}https:\/\/app\.t3\.codes\/new\?/m);
});

test("where lists child repositories in a multi-repo folder and stays quiet elsewhere", () => {
  const home = tempHome("mental-multi-");
  const project = join(home, "shop");
  for (const p of ["api", "packages/web"]) {
    mkdirSync(join(project, p, ".git"), { recursive: true });
  }
  mkdirSync(join(project, "node_modules", "dep", ".git"), { recursive: true });
  mkdirSync(join(project, ".hidden", ".git"), { recursive: true });
  mkdirSync(join(project, "docs"), { recursive: true });

  const data = ok(mental(home, project, ["where", "--json"]));
  assert.equal(data.mode, "personal");
  assert.deepEqual(data.childRepos, ["api", "packages/web"]);
  assert.match(data.hint, /inside one of them/);
  assert.match(mental(home, project, ["where"]).stdout, /^repos: {3}api, packages\/web$/m);

  const empty = ok(mental(home, join(project, "docs"), ["where", "--json"]));
  assert.equal("childRepos" in empty, false);
  assert.equal("hint" in empty, false);

  const repo = initRepo(home);
  const bound = ok(mental(home, repo.root, ["where", "--json"]));
  assert.equal("childRepos" in bound, false, "a git repo never gets the hint");
});

test("MCP: T3 Code settings gain and lose only Mental's entry, other keys kept byte for byte", () => {
  const original = `${JSON.stringify({ favorites: [{ provider: "cursor" }], mcpServers: { other: { command: "other" } } }, null, 2)}\n`;
  const { home } = t3Home({ settings: original });
  const env = gitEnv(home);
  const file = t3SettingsPath(home, env);

  const on = enableMcp(home, env);
  assert.ok(on.written.includes(file));
  enableMcp(home, env);
  const cfg = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(cfg.mcpServers.mental, mcpEntry());
  assert.deepEqual(cfg.mcpServers.other, { command: "other" });
  assert.deepEqual(cfg.favorites, [{ provider: "cursor" }]);

  const off = disableMcp(home, env);
  assert.ok(off.written.includes(file));
  assert.equal(readFileSync(file, "utf8"), original);
  assert.equal(disableMcp(home, env).written.includes(file), false, "second off is a no-op");
});

test("MCP: an empty mcpServers object is removed again on off", () => {
  const original = `${JSON.stringify({ favorites: [] }, null, 2)}\n`;
  const { home } = t3Home({ settings: original });
  const env = gitEnv(home);
  enableMcp(home, env);
  disableMcp(home, env);
  assert.equal(readFileSync(t3SettingsPath(home, env), "utf8"), original);
});

test("MCP: invalid T3 settings are never touched; no T3 install means no T3 write", () => {
  const broken = '{ "favorites": [ ';
  const { home } = t3Home({ settings: broken });
  const env = gitEnv(home);
  const on = enableMcp(home, env);
  assert.equal(on.ok, true, "Cursor and Claude still register");
  assert.equal(on.skipped?.[0]?.file, t3SettingsPath(home, env));
  assert.equal(readFileSync(t3SettingsPath(home, env), "utf8"), broken);
  assert.equal(disableMcp(home, env).skipped?.[0]?.file, t3SettingsPath(home, env));
  assert.equal(readFileSync(t3SettingsPath(home, env), "utf8"), broken);

  const bare = tempHome("mental-no-t3-");
  const res = enableMcp(bare, gitEnv(bare));
  assert.equal(res.written.some((f) => f.includes(".t3")), false);
  assert.equal(existsSync(join(bare, ".t3")), false);
});

test("MCP: option mcp on/off reaches T3 Code through the CLI", () => {
  const { home } = t3Home({ settings: "{}\n" });
  const cwd = initRepo(home).root;
  const file = t3SettingsPath(home, gitEnv(home));
  const on = ok(mental(home, cwd, ["option", "mcp", "on", "--json"]));
  assert.ok(on.written.includes(file));
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).mcpServers.mental, mcpEntry());
  const off = ok(mental(home, cwd, ["option", "mcp", "off", "--json"]));
  assert.ok(off.written.includes(file));
  assert.equal(readFileSync(file, "utf8"), "{}\n");
});

test("handoff --share drops T3 thread links but keeps the user's own copy and other refs", () => {
  const { home } = t3Home();
  const repo = initRepo(home);
  const inT3 = { T3CODE_THREAD_ID: THREAD };
  const link = `https://app.t3.codes/threads/${ENV_ID}/${THREAD}`;
  ok(mental(home, repo.root, ["park", "--resume", "Next: a", "--ref", "https://example.com/spec", "--via", "cli", "--json"], inT3));
  const out = join(home, "share-out");
  const shared = ok(
    mental(home, repo.root, ["handoff", "--title", "Ship", "--resume", "Next: b", "--share", out, "--via", "cli", "--json"], inT3),
  );
  assert.ok(shared, "handoff with --share succeeds");

  const local = journalText(home, repo);
  assert.equal(local.split(`Ref: ${link}`).length - 1, 2, "the local journal keeps both thread links");

  const id = ok(mental(home, repo.root, ["where", "--json"])).id;
  const day = ok(mental(home, repo.root, ["brief", "--json"])).hops[0].date;
  const packed = readFileSync(join(out, "slices", id, "journal", `${day}.md`), "utf8");
  assert.doesNotMatch(packed, /app\.t3\.codes/);
  assert.match(packed, /^Ref: https:\/\/example\.com\/spec$/m);
  assert.match(packed, /^Resume: Next: a$/m);
  assert.match(packed, /^Resume: Next: b$/m);
});

test("handoff --share also drops the T3 thread link from the refs of a note", () => {
  const { home } = t3Home();
  const repo = initRepo(home);
  const inT3 = { T3CODE_THREAD_ID: THREAD };
  const own = "https://example.com/a,b";
  ok(mental(home, repo.root, ["park", "--resume", "Next: a", "--attention", "Check y", "--kind", "verify", "--ref", own, "--ref", "src/app/[id]/page.tsx", "--via", "cli", "--json"], inT3));
  const out = join(home, "share-out");
  ok(mental(home, repo.root, ["handoff", "--title", "Ship", "--resume", "Next: b", "--share", out, "--via", "cli", "--json"], inT3));
  const id = ok(mental(home, repo.root, ["where", "--json"])).id;
  const read = (dir) => {
    const at = join(dir, id, "attention");
    return readFileSync(join(at, readdirSync(at).find((n) => n.endsWith("check-y.md"))), "utf8");
  };
  assert.match(read(join(home, ".mental", "projects")), /app\.t3\.codes/, "the local note keeps the link");
  const packed = read(join(out, "slices"));
  assert.doesNotMatch(packed, /app\.t3\.codes/);
  assert.match(packed, /^refs: \["https:\/\/example\.com\/a,b", "?src\/app\/\[id\]\/page\.tsx"?\]$/m);
});

test("taking out the thread link does not turn the next line of a journal into a heading", () => {
  const link = `Ref: https://app.t3.codes/threads/${ENV_ID}/${THREAD}\n`;
  const day = (first, rest) => `# 2026-12-25\n\n## 15:09 — Parked\n${first}${rest}\n\n## 14:00 — Ship\nResume: a\n`;
  const guard = "Ref: T3 Code thread\n";
  for (const rest of ["  ## Not a heading", "  Via: import other"]) {
    assert.equal(withoutT3Refs("journal", day(link, rest)), day(guard, rest));
    assert.equal(withoutT3Refs("journal", day(link + link, rest)), day(guard, rest));
    // The mark of an imported entry goes on the next sync, and then the line after it is the first one.
    assert.equal(withoutT3Refs("journal", day(`Via: import backup\n${link}`, rest)), day(`${guard}Via: import backup\n`, rest));
    assert.equal(withoutT3Refs("note", day(link, rest)), day("", rest), "a note has no entries to protect");
  }
  assert.equal(withoutT3Refs("journal", day(link, "Text")), day("", "Text"));
});

test("the CLI and the server take the same links out of a front matter", async () => {
  const rules = (file) => /const THREADS[\s\S]*?(?=\n\/\*\*\n \* The (?:body|text))/.exec(readFileSync(new URL(file, import.meta.url), "utf8"))[0].replace(/= .*threads\/.;/, "");
  const frontMatter = (file) => /function withoutFrontLinks[\s\S]*?\n}/.exec(readFileSync(new URL(file, import.meta.url), "utf8"))[0].replace("(text: string): string", "(text)");
  const [cli, server] = ["../bin/lib/t3.mjs", "../service/src/t3-refs.ts"];
  assert.equal(rules(cli), rules(server));
  assert.equal(frontMatter(cli), frontMatter(server));
});

test("a thread link goes whatever white space is after Ref:", () => {
  const link = `https://app.t3.codes/threads/${ENV_ID}/${THREAD}`;
  for (const gap of ["", "  ", "\t"]) {
    assert.equal(withoutT3Refs("journal", `## 15:09 — Parked\nResume: a\nRef:${gap}${link}\nText\n`), "## 15:09 — Parked\nResume: a\nText\n");
  }
});

test("handoff --share cleans every journal file and changes no other byte", () => {
  const { home } = t3Home();
  const repo = initRepo(home);
  const link = `Ref: https://app.t3.codes/threads/${ENV_ID}/${THREAD}\n`;
  ok(mental(home, repo.root, ["park", "--resume", "Next: a", "--via", "cli", "--json"]));
  const id = ok(mental(home, repo.root, ["where", "--json"])).id;
  const root = join(home, ".mental", "projects", id);
  mkdirSync(join(root, "notes"), { recursive: true });
  const latin = Buffer.from("# Caf\xe9 r\xe9sum\xe9\n", "latin1");
  const put = (rel, bytes) => writeFileSync(join(root, ...rel.split("/")), bytes);
  put("journal/2026-12-25.md.bak", `## 15:09 — Parked\n${link}Text\n`);
  put("journal/2026-12-24.md", Buffer.concat([Buffer.from("## 15:09 Parked\n"), latin, Buffer.from(link)]));
  put("notes/latin.md", latin);
  const out = join(home, "share-out");
  ok(mental(home, repo.root, ["handoff", "--title", "Ship", "--resume", "Next: b", "--share", out, "--via", "cli", "--json"]));
  const packed = (rel) => readFileSync(join(out, "slices", id, ...rel.split("/")));
  assert.equal(packed("journal/2026-12-25.md.bak").toString(), "## 15:09 — Parked\nText\n");
  assert.deepEqual(packed("journal/2026-12-24.md"), Buffer.concat([Buffer.from("## 15:09 Parked\n"), latin]));
  assert.deepEqual(packed("notes/latin.md"), latin);
});

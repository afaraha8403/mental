import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env as cfEnv } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeGitHub } from "../e2e/fake-github-core.mjs";
import { forgetRepositories } from "../src/cleanup";
import { spaceStub } from "../src/spaces";
import { MAX_SPACE_BYTES, SyncSpace, TOMBSTONE_TTL_MS } from "../src/sync-space";
import { teamSpace } from "../src/team-sync";
import { useFakeGitHub } from "./github-fake";
import { call, db, grantPro, type Paired, pairDevice, type Session, sha256, signIn, unique } from "./helpers";

const env = cfEnv as Env;
let gh: FakeGitHub;
let logged: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  gh = useFakeGitHub();
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const THREAD = "https://app.t3.codes/threads/abc";
const run = (sql: string, ...values: unknown[]) => db().prepare(sql).bind(...values).run();

type Answer = { status: string; seq: number; visibility: string; shared_from: number | null; server?: { seq: number; hash: string } };

/** One person with one computer and their own project of the repository. */
class Person {
  cursor = "";
  since = 0;
  /** What the computer has of the others: key to body. */
  overlay = new Map<string, string>();
  constructor(
    readonly team: string,
    readonly session: Session,
    readonly login: string,
    readonly device: Paired,
    readonly project: string,
  ) {}
  get id() {
    return this.session.accountId;
  }
  act(action: string, json: object = {}) {
    return call(`/v1/dash/repositories/${this.team}/team/${action}`, { json, cookie: this.session.cookie });
  }
  async push(...changes: object[]): Promise<Answer[]> {
    const res = await call(`/v1/spaces/${this.project}/push`, { json: { changes }, bearer: this.device.token });
    expect(res.status).toBe(200);
    return res.body.results;
  }
  /** Writes a note like the CLI: `join` only for one that is new since the join. */
  async note(key: string, body: string, o: { join?: number; base?: string; visibility?: string; base_seq?: number } = {}): Promise<Answer> {
    const [r] = await this.push({ key, kind: "note", visibility: "team", base: null, hash: await sha256(body), body, ...o });
    return r;
  }
  async hop(text: string, o: { join?: number; base?: string; visibility?: string; base_seq?: number; replaces?: string[] } = {}): Promise<Answer & { key: string }> {
    const hash = await sha256(text);
    const [r] = await this.push({ key: hash, kind: "hop", visibility: "team", base: null, hash, body: text, ...o });
    return { ...r, key: hash };
  }
  remove(key: string, base: string) {
    return this.push({ key, kind: "note", visibility: "team", base, hash: "-", deleted: true });
  }
  share(...keys: string[]) {
    return call(`/v1/spaces/${this.project}/share`, { json: { keys }, bearer: this.device.token });
  }
  get own() {
    return spaceStub(env, this.project);
  }
  /** Lets the alarm of the person's own space send the outbox. It can be running already: then it only waits. */
  async deliver() {
    await runDurableObjectAlarm(this.own);
    await vi.waitFor(
      async () => {
        const due = await runInDurableObject(this.own, (_: SyncSpace, s) => s.storage.sql.exec("SELECT 1 FROM outbox, meta WHERE k = 'outbox_at' AND CAST(v AS INTEGER) <= ? LIMIT 1", Date.now()).toArray().length);
        expect(due).toBe(0);
      },
      { timeout: 5000, interval: 10 },
    );
  }
  /** Reads like the CLI, until there is no more, and keeps what the others shared. */
  async sync(limit = 500) {
    for (;;) {
      const { status, body } = await call(`/v1/spaces/${this.project}/changes?since=${this.since}&team_since=${this.cursor}&limit=${limit}`, { bearer: this.device.token });
      expect(status).toBe(200);
      this.since = body.last_seq;
      const { team } = body;
      if (team?.state === "none") this.overlay.clear();
      if (team?.state === "on") {
        if (team.reset) this.overlay.clear();
        for (const c of team.changes) {
          if (c.deleted) this.overlay.delete(c.key);
          else this.overlay.set(c.key, c.body);
        }
        this.cursor = team.cursor;
      }
      if (!body.more && !team?.more) return team;
    }
  }
  async sees() {
    await this.sync();
    return Object.fromEntries(this.overlay);
  }
}

/** Ada and Ben joined the team sync of a repository that has a plan. */
async function pair(o: { join?: boolean } = {}) {
  const owner = `org-${unique()}`;
  const name = `${owner}/app`;
  const repo = gh.addRepo({ owner, name: "app" });
  gh.install(owner);
  let id = "";
  const person = async (level: "write" | "admin") => {
    const session = await signIn();
    const { login } = (await call("/v1/dash/me", { cookie: session.cookie })).body.github as { login: string };
    gh.setPermission(name, login, level);
    const device = await pairDevice(session);
    const { project } = (await call("/v1/projects", { json: { name: "app", kind: "repo", origin: `github.com/${name}` }, bearer: device.token })).body;
    await call("/v1/dash/repositories", { cookie: session.cookie });
    id = (await db().prepare("SELECT id FROM repositories WHERE provider_repo_id = ?").bind(String(repo.id)).first<{ id: string }>())!.id;
    return new Person(id, session, login, device, project.id);
  };
  const ada = await person("admin");
  const ben = await person("write");
  await grantPro("repository", id);
  if (o.join !== false) {
    expect((await ben.act("on")).status).toBe(200);
    for (const p of [ada, ben]) expect((await p.act("join")).status).toBe(200);
  }
  return { id, name, ada, ben };
}

/** Everything the team space stores, not only what it answers. */
const stored = (id: string, space = 1) =>
  runInDurableObject(teamSpace(env, id, space), (_: SyncSpace, s) => s.storage.sql.exec("SELECT key, body, deleted, device_id FROM records ORDER BY seq").toArray() as { key: string; body: string | null; deleted: number }[]);
const live = async (id: string) => (await stored(id)).filter((r) => !r.deleted).map((r) => r.key);
const outbox = (p: Person) => runInDurableObject(p.own, (_: SyncSpace, s) => s.storage.sql.exec("SELECT key, withdraw, refused FROM outbox ORDER BY seq").toArray());

describe("a link to a note in its author's own list", () => {
  const doc = (title: string) => `---\ntitle: ${title}\ntimestamp: 2026-03-02T10:00:00.000Z\n---\n`;
  const where = (reader: Person, author: Person, key: string) => call(`/v1/dash/projects/${author.project}/note/team?key=${encodeURIComponent(key)}`, { cookie: reader.session.cookie });

  it("leads a teammate to the team copy, and to nothing that the author did not share", async () => {
    const { id, ada, ben } = await pair();
    await ada.note("notes/a.md", doc("A"), { join: 1 });
    await ada.note("notes/p.md", doc("P"), { join: 1, visibility: "private" });

    const shared = (await where(ben, ada, "notes/a.md")).body;
    expect(shared).toMatchObject({ repository: id, key: "notes/a.md" });
    const read = await call(`/v1/dash/repositories/${id}/team/note?author=${shared.author}&key=notes%2Fa.md`, { cookie: ben.session.cookie });
    expect(read.body.note).toMatchObject({ title: "A" });
    for (const key of ["notes/p.md", "notes/none.md"]) expect((await where(ben, ada, key)).status).toBe(404);

    // The team gets a journal entry without its thread link, so under another key.
    const hop = await ada.hop(`2026-12-26\n10:00 Work\nRef: ${THREAD}\nDone.`, { join: 1 });
    const entry = (await where(ben, ada, hop.key)).body;
    expect(entry.key).not.toBe(hop.key);
    const text = await call(`/v1/dash/repositories/${id}/team/note?author=${entry.author}&key=${entry.key}`, { cookie: ben.session.cookie });
    expect(text.status).toBe(200);
  });

  it("asks a person who did not join to join, and tells a stranger nothing", async () => {
    const { ada, ben } = await pair({ join: false });
    await ada.act("on");
    await ada.act("join");
    await ada.note("notes/a.md", doc("A"), { join: 1 });
    expect((await where(ben, ada, "notes/a.md")).body.error).toMatchObject({ code: "team_not_joined", repository: ben.team });
    expect((await where(ben, ben, "notes/none.md")).status).toBe(404);

    const stranger = await signIn();
    const refused = await call(`/v1/dash/projects/${ada.project}/note/team?key=notes%2Fa.md`, { cookie: stranger.cookie });
    expect(refused.status).toBe(404);
  });
});

describe("what is shared", () => {
  it("comes with the names of the people who wrote it", async () => {
    const { id, ada, ben } = await pair();
    await ada.note("notes/a.md", "from ada", { join: 1 });
    await ada.deliver();
    expect(await ben.sync()).toMatchObject({ repository_id: id, people: [{ id: ada.id, name: ada.login }] });
    expect((await ben.sync()).people).toEqual([]);
  });

  it("is only what was written after joining", async () => {
    const { id, ada, ben } = await pair({ join: false });
    await ada.note("notes/old.md", "old");
    await ben.act("on");
    await ada.note("notes/on.md", "sync is on, but Ada has not joined", { join: 1 });
    await ada.act("join");
    await ben.act("join");
    expect((await ada.note("notes/new.md", "new", { join: 1 })).shared_from).toBe(1);
    // A computer that has not heard of the join names none.
    await ada.note("notes/offline.md", "written offline");
    await ada.deliver();
    expect(await ben.sees()).toEqual({ "notes/new.md": "new" });
    expect(await live(id)).toEqual(["notes/new.md"]);
    // Everybody has their own notes in their own part only.
    expect(await ada.sees()).toEqual({});
  });

  it("does not grow by an edit, an old mark or a wrong number", async () => {
    const { id, ada } = await pair({ join: false });
    await ada.note("notes/old.md", "old");
    await ada.act("on");
    await ada.act("join");
    const mark = "---\nvisibility: team\n---\nold";
    expect((await ada.note("notes/old.md", mark, { base: await sha256("old"), join: 1 })).shared_from).toBeNull();
    for (const join of [0, 2, 99]) expect((await ada.note(`notes/${join}.md`, "x", { join })).shared_from).toBeNull();
    expect(await outbox(ada)).toEqual([]);
    expect(await stored(id)).toEqual([]);
  });

  it("never holds a private note, a status or a T3 link", async () => {
    const { id, ada } = await pair();
    await ada.note("notes/private.md", "private", { join: 1, visibility: "private" });
    await ada.push({ key: "status/current.md", kind: "status", visibility: "team", base: null, hash: await sha256("s"), body: "s", join: 1 });
    const hop = await ada.hop(`2026-12-26\n10:00 Work\nRef: ${THREAD}\nDone.`, { join: 1 });
    await ada.deliver();
    const rows = await stored(id);
    expect(rows.map((r) => r.body)).toEqual(["2026-12-26\n10:00 Work\nDone."]);
    expect(rows[0].key).toBe(await sha256(rows[0].body!));
    expect(rows[0].key).not.toBe(hop.key);
  });

  it("goes on with an edit by a computer that lost its memory", async () => {
    const { ada, ben } = await pair();
    await ada.note("notes/a.md", "one", { join: 1 });
    expect((await ada.note("notes/a.md", "two", { base: await sha256("one") })).shared_from).toBe(1);
    await ada.deliver();
    expect(await ben.sees()).toEqual({ "notes/a.md": "two" });
  });

  it("begins again with every join", async () => {
    const { ada, ben } = await pair();
    await ada.note("notes/a.md", "one", { join: 1 });
    await ada.deliver();
    await ada.act("leave");
    await ada.note("notes/left.md", "while away", { join: 1 });
    await ada.act("join");
    const { join } = await ada.sync();
    expect(join).toBe(3);
    // The shared version stays as it is. The person can pick the note again.
    await ada.note("notes/a.md", "two", { base: await sha256("one"), join });
    await ada.note("notes/new.md", "new", { join });
    await ada.deliver();
    expect(await ben.sees()).toEqual({ "notes/a.md": "one", "notes/new.md": "new" });
    expect((await ada.share("notes/a.md")).body).toMatchObject({ shared: ["notes/a.md"], refused: [] });
    await ada.deliver();
    expect(await ben.sees()).toEqual({ "notes/a.md": "two", "notes/new.md": "new" });
  });

  it("does not grow while team sync is off", async () => {
    const { ada, ben } = await pair();
    await ada.act("off");
    expect((await ada.sync())).toMatchObject({ state: "none", reason: "off", join: null });
    await ada.note("notes/off.md", "while off", { join: 1 });
    await ada.act("on");
    await ada.note("notes/on.md", "on again", { join: 1 });
    await ada.deliver();
    expect(await ben.sees()).toEqual({ "notes/on.md": "on again" });
  });
});

describe("sharing older notes", () => {
  it("shares what the person picks, and refuses private and unknown ones", async () => {
    const { ada, ben } = await pair({ join: false });
    await ada.note("notes/a.md", "a");
    await ada.note("notes/b.md", "b");
    await ada.note("notes/p.md", "p", { visibility: "private" });
    expect((await ada.share("notes/a.md")).status).toBe(409);
    await ben.act("on");
    await ben.act("join");
    await ada.act("join");
    const { body } = await ada.share("notes/a.md", "notes/p.md", "notes/none.md");
    expect(body).toMatchObject({ shared: ["notes/a.md"], refused: [{ key: "notes/p.md", reason: "private" }, { key: "notes/none.md", reason: "not_found" }] });
    await ada.deliver();
    expect(await ben.sees()).toEqual({ "notes/a.md": "a" });
  });

  it("can share a journal entry from before the CLI told what is private", async () => {
    const { ada, ben } = await pair();
    const { key } = await ada.hop("2026-12-01\n10:00 Old\nText", { visibility: "private" });
    expect((await ada.share(key)).body.refused).toHaveLength(1);
    await runInDurableObject(ada.own, (_: SyncSpace, s) => void s.storage.sql.exec("UPDATE meta SET v = '1' WHERE k = 'marks_from'"));
    expect((await ada.share(key)).body.shared).toEqual([key]);
    await ada.deliver();
    expect(Object.keys(await ben.sees())).toEqual([key]);
  });
});

describe("the lists on the web", () => {
  const list = (p: Person, path: string) => call(`/v1/dash/${path}`, { cookie: p.session.cookie });
  const doc = (title: string) => `---\ntitle: ${title}\ntimestamp: 2026-03-02T10:00:00.000Z\n---\n`;

  it("offers the older notes that can be shared, and shares the ones that the person picks", async () => {
    const { id, ada, ben } = await pair({ join: false });
    await ada.note("notes/a.md", doc("A"));
    await ada.note("notes/b.md", doc("B"));
    await ada.note("notes/p.md", doc("P"), { visibility: "private" });
    const own = `projects/${ada.project}/notes`;
    expect((await list(ada, `${own}?older=1`)).body.error.code).toBe("team_not_joined");
    expect((await call(`/v1/dash/repositories/${id}/team/share`, { json: { keys: ["notes/a.md"] }, cookie: ada.session.cookie })).body.error.code).toBe("team_off");
    await ada.act("on");
    for (const p of [ada, ben]) await p.act("join");
    await ada.note("notes/new.md", doc("New"), { join: 1 });

    const older = async () => (await list(ada, `${own}?older=1`)).body.notes.map((n: { key: string }) => n.key);
    expect(await older()).toEqual(["notes/b.md", "notes/a.md"]);
    const shared = await call(`/v1/dash/repositories/${id}/team/share`, { json: { keys: ["notes/a.md", "notes/p.md"] }, cookie: ada.session.cookie });
    expect(shared.body).toMatchObject({ shared: ["notes/a.md"], refused: [{ key: "notes/p.md", reason: "private" }] });
    expect(await older()).toEqual(["notes/b.md"]);
    const sharing = Object.fromEntries((await list(ada, own)).body.notes.map((n: { key: string; sharing: string | null }) => [n.key, n.sharing]));
    expect(sharing).toEqual({ "notes/a.md": "team", "notes/new.md": "team", "notes/b.md": null, "notes/p.md": "private" });

    await ada.act("leave");
    expect((await list(ada, own)).body.notes.every((n: { sharing: string | null }) => n.sharing !== "team")).toBe(true);
    expect((await call(`/v1/dash/repositories/${id}/team/share`, { json: { keys: ["notes/b.md"] }, cookie: ada.session.cookie })).body.error.code).toBe("team_not_joined");
  });

  it("says which notes the team still has from a join that is over", async () => {
    const { ada } = await pair();
    const own = `projects/${ada.project}/notes`;
    const sharing = async (query = "") => Object.fromEntries((await list(ada, own + query)).body.notes.map((n: { key: string; sharing: string | null }) => [n.key, n.sharing]));
    await ada.note("notes/a.md", doc("A"), { join: 1 });
    await ada.note("notes/p.md", doc("P"), { join: 1, visibility: "private" });
    // The team gets a journal entry without its links, so under another key.
    const hop = await ada.hop(`2026-12-01\n10:00 Hop\nVia: ${THREAD}`, { join: 1 });
    await ada.deliver();
    expect(await sharing()).toEqual({ "notes/a.md": "team", "notes/p.md": "private", [hop.key]: "team" });

    await ada.act("leave");
    await ada.note("notes/left.md", doc("Left"), { join: 1 });
    const kept = { "notes/a.md": "earlier", "notes/p.md": "private", [hop.key]: "earlier", "notes/left.md": null };
    expect(await sharing()).toEqual(kept);
    await ada.act("join");
    expect(await sharing()).toEqual(kept);
    expect(await sharing("?older=1")).toEqual({ "notes/a.md": "earlier", [hop.key]: "earlier", "notes/left.md": null });

    await ada.share("notes/a.md");
    expect(await sharing()).toEqual({ ...kept, "notes/a.md": "team" });
    await ada.act("off");
    expect(await sharing()).toEqual({ "notes/a.md": null, "notes/p.md": "private", [hop.key]: null, "notes/left.md": null });
    await ada.act("on");
    await ada.act("leave", { withdraw: true });
    expect(await sharing()).toEqual({ "notes/a.md": null, "notes/p.md": "private", [hop.key]: null, "notes/left.md": null });
  });

  it("filters and opens the notes of the team, and counts them by person", async () => {
    const { id, ada, ben } = await pair();
    await ada.note("notes/a.md", `${doc("From Ada")}\n# From Ada\n\nRetries need **jitter**.`, { join: 1 });
    await ada.note("notes/p.md", doc("Mine"), { join: 1, visibility: "private" });
    await ben.note("notes/b.md", doc("From Ben"), { join: 1 });
    for (const p of [ada, ben]) await p.deliver();
    const team = `repositories/${id}/team`;
    const feed = async (query: string) => (await list(ben, `notes?in=${ben.project}&${query}`)).body;
    const titles = async (query: string) => (await feed(query)).notes.map((n: { title: string }) => n.title);
    expect(await titles("q=JITTER%20retries")).toEqual(["From Ada"]);
    expect(await titles("q=mine")).toEqual([]);
    expect(await titles(`by=${ben.id}`)).toEqual(["From Ben"]);
    expect(await titles(`by=${ada.id}`)).toEqual(["From Ada"]);
    expect((await list(ben, "notes?in=prj_of_someone_else")).body.notes).toEqual([]);
    const { summary } = await feed("q=jitter");
    expect(summary).toMatchObject({ total: 2, kinds: { note: 2 } });
    expect(summary.people.map((p: { name: string; count: number }) => [p.name, p.count]).sort()).toEqual([[ada.login, 1], [ben.login, 1]].sort());

    const open = (p: Person, author: string, key: string) => list(p, `${team}/note?author=${author}&key=${encodeURIComponent(key)}`);
    expect((await open(ben, ada.id, "notes/a.md")).body).toMatchObject({ text: "Retries need **jitter**.", note: { title: "From Ada", author: { name: ada.login, me: false } } });
    expect((await open(ben, ada.id, "notes/p.md")).status).toBe(404);
    expect((await list(ben, `projects/${ada.project}/note?key=notes/p.md`)).status).toBe(403);
    await ben.act("leave");
    expect((await open(ben, ada.id, "notes/a.md")).body.error.code).toBe("team_not_joined");
  });

  it("brings everything together on the start page: own notes, those of teammates, what is open and who works on what", async () => {
    const { name, ada, ben } = await pair();
    const open = (title: string) => `---\ntitle: ${title}\nstatus: open\ntimestamp: ${new Date().toISOString()}\n---\n`;
    await ada.push({ key: "attention/q.md", kind: "attention", visibility: "team", base: null, body: open("Who owns refunds?"), hash: await sha256(open("Who owns refunds?")), join: 1 });
    await ada.note("notes/p.md", doc("Mine"), { join: 1, visibility: "private" });
    await ben.note("notes/b.md", doc("From Ben"), { join: 1 });
    for (const p of [ada, ben]) await p.deliver();
    const said = JSON.stringify({ focus: { text: "Refund webhook" }, branch: "refunds", via: "claude-code" });
    await call(`/v1/spaces/${ada.project}/presence`, { json: { body: said, hash: await sha256(said) }, bearer: ada.device.token });

    const { body } = await list(ben, "home");
    expect(body.recent.map((n: { title: string; team: string | null; author: { me: boolean } }) => [n.title, n.team, n.author.me])).toEqual([["Who owns refunds?", ada.team, false], ["From Ben", null, true]]);
    expect(body.open).toMatchObject({ total: 1, notes: [{ title: "Who owns refunds?", repository: { id: ben.project, name } }] });
    expect(body.repositories).toMatchObject([
      { id: ben.project, name, origin: `github.com/${name}`, icon: null, total: 2, open: 1, kinds: { attention: 1, note: 1 }, latest: { title: "Who owns refunds?", author: { name: ada.login } }, people: [{ name: ada.login }] },
    ]);
    expect(body.working).toMatchObject([{ text: "Refund webhook", branch: "refunds", via: "claude-code", person: { name: ada.login }, repository: { name } }]);
    // Their own work is not news to them.
    expect((await list(ada, "home")).body).toMatchObject({ working: [], missing: [] });

    expect((await list(ben, "notes?q=refunds")).body.notes.map((n: { title: string }) => n.title)).toEqual(["Who owns refunds?"]);
    expect((await list(ben, "notes?q=mine")).body.notes).toEqual([]);
    const { people } = (await list(ben, `repositories/${ada.team}/team`)).body.team;
    expect(people.find((p: { me: boolean }) => !p.me)).toMatchObject({ working: { text: "Refund webhook" } });

    await ben.act("leave");
    const after = (await list(ben, "home")).body;
    expect([after.recent.length, after.open.total, after.working.length]).toEqual([1, 0, 0]);
  });

  it("shows the icon of a teammate's repository, but not to a person who left or never came", async () => {
    const { name, ada, ben } = await pair();
    const svg = '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
    const put = (who: typeof ada, project: string, data: unknown) => call(`/v1/projects/${project}/icon`, { method: "PUT", json: { data }, bearer: who.device.token });
    for (const bad of [btoa("<html><svg></svg></html>"), "no base64!", 7, btoa("\x89PNG\r\n\x1a\n" + "x".repeat(128 * 1024))]) expect((await put(ada, ada.project, bad)).status).toBe(400);
    expect((await put(ben, ada.project, btoa(svg))).status).toBe(403);
    expect((await put(ada, ada.project, btoa(svg))).status).toBe(200);

    const iconOf = async (who: typeof ada) => {
      const [a, b] = [(await list(who, "home")).body.repositories[0].icon, (await list(who, "repositories")).body.repositories.find((r: { name: string }) => r.name === name).icon];
      expect(a).toBe(b);
      return a as string | null;
    };
    const address = (await iconOf(ben))!;
    expect(address).toMatch(new RegExp(`^/v1/dash/projects/${ada.project}/icon\\?v=[0-9a-f]{16}$`));
    const image = await call(address, { cookie: ben.session.cookie });
    expect([image.status, image.body]).toEqual([200, svg]);
    expect(image.headers.get("Content-Type")).toBe("image/svg+xml");
    expect(image.headers.get("Content-Security-Policy")).toBe("default-src 'none'; style-src 'unsafe-inline'; sandbox");
    expect((await call(address, { cookie: (await signIn()).cookie })).status).toBe(404);

    // An own icon goes first.
    await put(ben, ben.project, btoa("<svg></svg>"));
    expect(await iconOf(ben)).toContain(ben.project);
    await put(ben, ben.project, null);
    await ben.act("leave");
    expect(await iconOf(ben)).toBeNull();
    expect((await call(address, { cookie: ben.session.cookie })).status).toBe(404);
  });

  it("shows the notes of the team with their authors, only to the people who joined", async () => {
    const { id, name, ada, ben } = await pair();
    await ada.note("notes/a.md", doc("From Ada"), { join: 1 });
    await ada.note("notes/p.md", doc("Mine"), { join: 1, visibility: "private" });
    await ada.deliver();
    await ben.note("notes/b.md", doc("From Ben"), { join: 1 });
    await ben.deliver();
    const { body } = await list(ben, `notes?in=${ben.project}`);
    expect([body.next, body.missing]).toEqual([null, []]);
    expect(body.notes.map((n: { title: string; author: object; sharing?: string }) => [n.title, n.author, n.sharing])).toEqual([
      ["From Ben", { id: ben.id, name: ben.login, avatar: expect.stringContaining("avatars.githubusercontent.com"), me: true }, "team"],
      ["From Ada", { id: ada.id, name: ada.login, avatar: expect.stringContaining("avatars.githubusercontent.com"), me: false }, undefined],
    ]);
    // Without the right on GitHub the page says that the notes of the team are missing, and shows the own ones.
    gh.setPermission(name, ben.login, "read");
    await run("UPDATE connections SET repositories_at = NULL WHERE account_id = ?", ben.id);
    await run("DELETE FROM repo_access WHERE account_id = ?", ben.id);
    const lost = (await list(ben, `notes?in=${ben.project}`)).body;
    expect(lost.notes.map((n: { title: string }) => n.title)).toEqual(["From Ben"]);
    expect(lost.missing).toEqual([{ id: ben.project, name, reason: "no_access" }]);
    await ben.act("leave");
    expect((await list(ben, `notes?in=${ben.project}`)).body.missing).toEqual([]);
  });

  it("goes through the notes of several lists in pages, each note once, also when they have one time", async () => {
    const { ada, ben } = await pair();
    const at = (i: number) => `---\ntitle: N${i}\ntimestamp: 2026-03-0${1 + (i % 2)}T10:00:00.000Z\n---\n`;
    for (const p of [ada, ben]) {
      await p.push(...(await Promise.all(Array.from({ length: 60 }, async (_, i) => ({ key: `notes/${i}.md`, kind: "note", visibility: "team", base: null, body: at(i), hash: await sha256(at(i)), join: 1 })))));
      await p.deliver();
    }
    const seen: string[] = [];
    for (let query = ""; ; ) {
      const { body } = await list(ben, `notes${query}`);
      seen.push(...body.notes.map((n: { key: string; author: { id: string } }) => `${n.author.id} ${n.key}`));
      if (body.next === null) break;
      query = `?before=${body.next}`;
    }
    expect([seen.length, new Set(seen).size]).toEqual([120, 120]);
    expect((await list(ben, "notes?before=x")).status).toBe(400);
  });

  it("says what still waits to be shared, and why", async () => {
    const { id, ada } = await pair();
    const waiting = async () => (await list(ada, `repositories/${id}/team`)).body.team.waiting;
    expect(await waiting()).toEqual({ copies: 0, withdrawals: 0, reason: null });
    await grantPro("account", ada.id);
    await run("UPDATE entitlements SET ends_at = ? WHERE owner_id = ?", Date.now() - 1000, id);
    await ada.note("notes/a.md", doc("A"), { join: 1 });
    await ada.deliver();
    expect(await waiting()).toEqual({ copies: 1, withdrawals: 0, reason: "read_only" });
  });
});

describe("taking back", () => {
  it("withdraws a note that is deleted or marked private, and shares it again when the mark goes", async () => {
    const { ada, ben } = await pair();
    await ada.note("notes/a.md", "a", { join: 1 });
    await ada.note("notes/b.md", "b", { join: 1 });
    await ada.deliver();
    expect(Object.keys(await ben.sees())).toHaveLength(2);
    await ada.remove("notes/a.md", await sha256("a"));
    await ada.note("notes/b.md", "private b", { base: await sha256("b"), visibility: "private" });
    await ada.deliver();
    expect(await ben.sees()).toEqual({});
    const now = await ada.note("notes/b.md", "public b", { base: await sha256("private b"), base_seq: 4 });
    expect(now.status).toBe("ok");
    await ada.deliver();
    expect(await ben.sees()).toEqual({ "notes/b.md": "public b" });
  });

  it("works after leaving, without a plan, and when the person lost every right", async () => {
    const { id, ada, ben } = await pair();
    await ben.note("notes/a.md", "a", { join: 1 });
    await ben.deliver();
    await ada.act(`people/${ben.id}/remove`);
    await run("DELETE FROM connections WHERE account_id = ?", ben.id);
    await grantPro("account", ben.id);
    await run("DELETE FROM entitlements WHERE owner_id = ?", id);
    await ben.remove("notes/a.md", await sha256("a"));
    await ben.deliver();
    expect(await live(id)).toEqual([]);
    expect(await outbox(ben)).toEqual([]);
  });

  it("lets private win when two computers disagree about a journal day", async () => {
    const { ada, ben } = await pair();
    const hop = await ada.hop("2026-12-26\n10:00 Work\nText", { join: 1 });
    const priv = await ada.hop("2026-12-26\n10:00 Work\nText", { base: hop.key, visibility: "private" });
    // The other computer saw the entry before it was private.
    const other = await ada.hop("2026-12-26\n10:00 Work\nText", { base: hop.key, base_seq: hop.seq });
    expect(other).toMatchObject({ status: "conflict", server: { seq: priv.seq, visibility: "private" } });
    await ada.deliver();
    expect(await ben.sees()).toEqual({});
    expect((await ada.hop("2026-12-26\n10:00 Work\nText", { base: hop.key, base_seq: priv.seq })).status).toBe("ok");
  });

  it("replaces an edited journal entry, also several times and back", async () => {
    const { ada, ben } = await pair();
    const text = (t: string) => `2026-12-26\n10:00 Work\n${t}`;
    const one = await ada.hop(text("one"), { join: 1 });
    await ada.deliver();
    const two = await ada.hop(text("two"), { join: 1, replaces: [one.key] });
    const three = await ada.hop(text("three"), { replaces: [two.key, one.key] });
    expect([two.shared_from, three.shared_from]).toEqual([1, 1]);
    await ada.deliver();
    expect(await ben.sees()).toEqual({ [three.key]: text("three") });
    // The person undoes the edits.
    const back = await ada.hop(text("one"), { base: one.key, replaces: [three.key, two.key] });
    expect(back).toMatchObject({ status: "ok", shared_from: 1 });
    await ada.deliver();
    expect(await ben.sees()).toEqual({ [one.key]: text("one") });
    expect(await ada.hop(text("one"), { base: one.key, replaces: [three.key, two.key] })).toMatchObject({ seq: back.seq });
  });

  it("keeps an edited entry as private or as old as the one it replaces", async () => {
    const { ada } = await pair();
    const old = await ada.hop("2026-12-20\n10:00 Old\nText");
    expect((await ada.hop("2026-12-20\n10:00 Old\nEdited", { join: 1, replaces: [old.key] })).shared_from).toBeNull();
    const secret = await ada.hop("2026-12-26\n10:00 Work\nText", { join: 1, visibility: "private" });
    expect(await ada.hop("2026-12-26\n10:00 Work\nEdited", { join: 1, replaces: [secret.key] })).toMatchObject({ visibility: "private", shared_from: 1 });
    expect(await outbox(ada)).toEqual([]);
  });

  it("keeps an entry that looks the same to teammates as another one that is still shared", async () => {
    const { ada, ben } = await pair();
    const plain = "2026-12-26\n10:00 Work\nDone.";
    const a = await ada.hop(plain, { join: 1 });
    const linked = `2026-12-26\n10:00 Work\nRef: ${THREAD}\nDone.`;
    const b = await ada.hop(linked, { join: 1 });
    await ada.deliver();
    expect(await ben.sees()).toEqual({ [a.key]: plain });
    await ada.hop(linked, { base: b.key, visibility: "private" });
    await ada.deliver();
    expect(await ben.sees()).toEqual({ [a.key]: plain });
    await ada.hop(plain, { base: a.key, visibility: "private" });
    await ada.deliver();
    expect(await ben.sees()).toEqual({});
  });
});

describe("deleting", () => {
  it("takes the shared copies back with the project, and a new project of the person can share again", async () => {
    const { id, name, ada, ben } = await pair();
    for (let i = 0; i < 4; i++) await ada.note(`notes/${i}.md`, `${i}`, { join: 1 });
    await ada.deliver();
    expect(await live(id)).toHaveLength(4);
    expect((await call(`/v1/dash/projects/${ada.project}/delete`, { json: { confirm: "app" }, cookie: ada.session.cookie })).status).toBe(200);
    expect(await live(id)).toEqual([]);
    expect(await ben.sees()).toEqual({});

    const { project } = (await call("/v1/projects", { json: { name: "app", kind: "repo", origin: `github.com/${name}` }, bearer: ada.device.token })).body;
    await call("/v1/dash/repositories", { cookie: ada.session.cookie });
    const again = new Person(id, ada.session, ada.login, ada.device, project.id);
    expect(await again.sync()).toMatchObject({ state: "none", reason: "not_joined" });
    await again.act("join");
    // The numbers of the new project begin at 1. They still count as newer than those of the old one.
    await again.note("notes/0.md", "again", { join: 3 });
    await again.deliver();
    expect(await ben.sees()).toEqual({ "notes/0.md": "again" });
  });

  it("takes them back with the account", async () => {
    const { id, ada, ben } = await pair();
    await ben.note("notes/a.md", "a", { join: 1 });
    await ben.deliver();
    expect((await call("/v1/dash/account/delete", { json: { confirm: "DELETE" }, cookie: ben.session.cookie })).status).toBe(200);
    expect((await stored(id)).every((r) => r.body === null)).toBe(true);
    expect(await ada.sees()).toEqual({});
  });

  it("forgets repositories that nobody uses, and keeps one with team sync", async () => {
    const { id } = await pair();
    const other = gh.addRepo({ owner: `org-${unique()}`, name: "old" });
    await run("INSERT INTO installations (provider, installation_id, owner_id, owner_login, updated_at) VALUES ('github', ?, '1', 'x', 1)", `old-${other.id}`);
    await run("INSERT INTO repositories (id, provider, host, provider_repo_id, full_name, owner_id, installation_id, updated_at) VALUES (?, 'github', 'github.com', ?, 'x/old', '1', ?, 1)", `repo_${other.id}`, String(other.id), `old-${other.id}`);
    await run("UPDATE repositories SET updated_at = 1 WHERE id = ?", id);
    await run("UPDATE repo_access SET checked_at = 1 WHERE repository_id = ?", id);
    await forgetRepositories(env);
    await forgetRepositories(env);
    const left = async (sql: string, value: string) => (await db().prepare(sql).bind(value).all()).results.length;
    expect(await left("SELECT 1 FROM repositories WHERE id = ?", `repo_${other.id}`)).toBe(0);
    expect(await left("SELECT 1 FROM installations WHERE installation_id = ?", `old-${other.id}`)).toBe(0);
    expect(await left("SELECT 1 FROM repositories WHERE id = ?", id)).toBe(1);
    expect(await left("SELECT 1 FROM repo_access WHERE repository_id = ?", id)).toBe(2);
  });
});

describe("delivery", () => {
  it.each(["before", "after"] as const)("is repeated when the call broke off %s the team space did its work", async (when) => {
    const { ada, ben } = await pair();
    const real = SyncSpace.prototype.copyIn;
    const spy = vi.spyOn(SyncSpace.prototype, "copyIn").mockImplementationOnce(async function (this: SyncSpace, ...args) {
      if (when === "after") await real.apply(this, args);
      throw new Error("connection lost");
    });
    await ada.note("notes/a.md", "a", { join: 1 });
    await ada.deliver();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(await outbox(ada)).toHaveLength(1);
    expect((await ada.sync()).waiting).toEqual({ copies: 1, withdrawals: 0, reason: "retrying" });
    await ada.deliver();
    expect(await outbox(ada)).toEqual([]);
    expect(await ben.sees()).toEqual({ "notes/a.md": "a" });
  });

  it("waits while the plan is over, says so, and goes on by itself with the next sync", async () => {
    const { id, ada, ben } = await pair();
    await grantPro("account", ada.id);
    await run("UPDATE entitlements SET ends_at = ? WHERE owner_id = ?", Date.now() - 1000, id);
    await ada.note("notes/a.md", "a", { join: 1 });
    await ada.deliver();
    expect(await outbox(ada)).toHaveLength(1);
    expect((await ada.sync()).waiting).toEqual({ copies: 1, withdrawals: 0, reason: "read_only" });
    await run("UPDATE entitlements SET ends_at = NULL WHERE owner_id = ?", id);
    await ada.sync();
    await ada.deliver();
    expect(await ben.sees()).toEqual({ "notes/a.md": "a" });
  });

  it("keeps the copies of a join that began while an older one was being sent", async () => {
    const { id, ada, ben } = await pair();
    const body = "written after joining again";
    const early = [{ key: "notes/new.md", kind: "note", visibility: "team", base: null, hash: await sha256(body), body, join: 3 }];
    // The space hears of the third join before the running alarm reads it.
    await ada.own.push({ accountId: ada.id, deviceId: "dev" }, early, { projectId: ada.project, join: 3 });
    await ada.deliver();
    expect(await outbox(ada)).toHaveLength(1);
    await ada.act("leave");
    await ada.own.retryOutbox();
    await ada.deliver();
    expect(await outbox(ada)).toHaveLength(1);
    await ada.act("join");
    await ada.own.retryOutbox();
    await ada.deliver();
    expect(await outbox(ada)).toEqual([]);
    expect(await live(id)).toEqual(["notes/new.md"]);
    expect(await ben.sees()).toEqual({ "notes/new.md": body });
  });

  it("does not let a share request of an older join take the place of a newer one", async () => {
    const { ada, ben } = await pair();
    await ada.note("notes/a.md", "a");
    await ada.act("leave");
    await ada.act("join");
    expect((await ada.share("notes/a.md")).body.shared).toEqual(["notes/a.md"]);
    expect(await ada.own.share(ada.id, ["notes/a.md"], { projectId: ada.project, join: 1 })).toEqual({ shared: ["notes/a.md"], refused: [] });
    await ada.deliver();
    expect(await ben.sees()).toEqual({ "notes/a.md": "a" });
  });

  it.each<[string, (id: string, p: Person) => Promise<unknown>, (id: string, p: Person) => Promise<unknown>]>([
    ["the person cannot push", (id, p) => run("UPDATE repo_access SET permission = 'read' WHERE repository_id = ? AND account_id = ?", id, p.id), (id, p) => run("UPDATE repo_access SET permission = 'push' WHERE repository_id = ? AND account_id = ?", id, p.id)],
    ["nobody confirmed the new owner", (id) => run("UPDATE repositories SET frozen_reason = 'new_owner' WHERE id = ?", id), (id) => run("UPDATE repositories SET frozen_reason = NULL WHERE id = ?", id)],
  ])("never shares later what was written while %s", async (_, stop, resume) => {
    const { id, ada, ben } = await pair();
    await grantPro("account", ada.id);
    await stop(id, ada);
    expect((await ada.sync()).join).toBeNull();
    expect((await ada.note("notes/meanwhile.md", "not for the team", { join: 1 })).shared_from).toBeNull();
    expect((await ada.share("notes/meanwhile.md")).status).toBe(403);
    await resume(id, ada);
    expect((await ada.sync()).join).toBe(1);
    await ada.note("notes/after.md", "again for the team", { join: 1 });
    await ada.own.retryOutbox();
    await ada.deliver();
    expect(await ben.sees()).toEqual({ "notes/after.md": "again for the team" });
  });

  it("takes a note back also when an entry of an earlier join looks the same", async () => {
    const { id, ada } = await pair();
    const text = "2026-12-26\n10:00 — Done\nNext";
    await ada.hop(`${text}\nRef: ${THREAD}`, { join: 1 });
    await ada.deliver();
    const [key] = await live(id);
    const body = (await stored(id))[0].body!;
    await ada.act("leave", { withdraw: true });
    await ada.act("join");
    const again = await ada.hop(body, { join: 3 });
    expect(again.key).toBe(key);
    await ada.deliver();
    expect(await live(id)).toEqual([key]);
    await ada.hop(body, { base: key, visibility: "private", base_seq: again.seq });
    await ada.deliver();
    expect(await live(id)).toEqual([]);
  });

  it("does not share an entry again that a newer version replaced", async () => {
    const { ada } = await pair();
    const old = await ada.hop("2026-12-26\n10:00 — Old", { join: 1 });
    await ada.hop("2026-12-26\n10:00 — New", { join: 1, replaces: [old.key] });
    expect((await ada.share(old.key)).body).toMatchObject({ shared: [], refused: [{ key: old.key, reason: "not_found" }] });
  });

  it("does not try again with every sync while that cannot help", async () => {
    const { id, ada } = await pair();
    await run("UPDATE repositories SET archived = 1 WHERE id = ?", id);
    await ada.note("notes/a.md", "a", { join: 1 });
    await ada.deliver();
    const due = () => runInDurableObject(ada.own, (_: SyncSpace, s) => Number(s.storage.sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = 'outbox_at'").one().v));
    const at = await due();
    expect(at).toBeGreaterThan(Date.now());
    expect((await ada.sync()).waiting.reason).toBe("archived");
    expect(await due()).toBe(at);
  });

  it("shares nothing with a new repository that takes over the address of a deleted one", async () => {
    const { id, name, ada } = await pair();
    await run("UPDATE repositories SET frozen_reason = 'deleted' WHERE id = ?", id);
    await ada.note("notes/old.md", "for the old repository", { join: 1 });
    await ada.deliver();
    expect(await outbox(ada)).toHaveLength(1);
    // What the event about the deleted repository does.
    gh.renameRepo(name, "deleted");
    await run("UPDATE projects SET repository_id = NULL WHERE repository_id = ?", id);
    gh.addRepo({ owner: name.split("/")[0], name: "app" });
    gh.setPermission(name, ada.login, "admin");
    await run("UPDATE connections SET repositories_at = NULL WHERE account_id = ?", ada.id);
    const { repositories } = (await call("/v1/dash/repositories", { cookie: ada.session.cookie })).body;
    const next = repositories.find((r: { name: string }) => r.name === name).id as string;
    expect(next).not.toBe(id);
    await grantPro("repository", next);
    for (const action of ["on", "join"]) expect((await call(`/v1/dash/repositories/${next}/team/${action}`, { json: {}, cookie: ada.session.cookie })).status).toBe(200);
    await ada.own.retryOutbox();
    await ada.deliver();
    expect(await stored(next)).toEqual([]);
    expect(await outbox(ada)).toEqual([]);
    // The person can still choose to share it there.
    expect((await ada.share("notes/old.md")).body.shared).toEqual(["notes/old.md"]);
    await ada.deliver();
    expect(await live(next)).toEqual(["notes/old.md"]);
  });

  it("keeps the repository of a project while the team can have notes of it", async () => {
    const { name, ada } = await pair();
    const remove = () => call(`/v1/projects/${ada.project}/origins?origin=${encodeURIComponent(`github.com/${name}`)}`, { method: "DELETE", bearer: ada.device.token });
    expect((await remove()).status).toBe(409);
    expect((await ada.sync()).state).toBe("on");
    expect((await call(`/v1/projects?origin=github.com/${name}`, { bearer: ada.device.token })).body.projects).toHaveLength(1);
  });

  it("keeps it also when the person joins while the address is being removed", async () => {
    const { name, ada, ben } = await pair({ join: false });
    await ben.act("on");
    let joined = false;
    const slow = new Proxy(env.DB, {
      get(t, p) {
        if (p === "batch")
          return async (statements: D1PreparedStatement[]) => {
            if (!joined) {
              joined = true;
              expect((await ada.act("join")).status).toBe(200);
            }
            return t.batch(statements);
          };
        const v = Reflect.get(t, p, t);
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
    const res = await call(`/v1/projects/${ada.project}/origins?origin=${encodeURIComponent(`github.com/${name}`)}`, { method: "DELETE", bearer: ada.device.token, env: { ...env, DB: slow } as Env });
    expect([joined, res.status]).toEqual([true, 409]);
    expect((await ada.sync()).state).toBe("on");
  });

  it("drops the copies of a join that is over", async () => {
    const { id, ada } = await pair();
    // Nothing goes to the team while the repository is archived, so the person leaves first in every run.
    await run("UPDATE repositories SET archived = 1 WHERE id = ?", id);
    await ada.note("notes/a.md", "a", { join: 1 });
    await ada.deliver();
    expect(await outbox(ada)).toHaveLength(1);
    await ada.act("leave");
    await run("UPDATE repositories SET archived = 0 WHERE id = ?", id);
    await ada.own.retryOutbox();
    await ada.deliver();
    expect(await outbox(ada)).toEqual([]);
    expect(await stored(id)).toEqual([]);
  });

  it("goes on when the team space is full: withdrawals work, and the refused note stays on the list", async () => {
    const { id, ada } = await pair();
    await ada.note("notes/a.md", "a", { join: 1 });
    await ada.deliver();
    await runInDurableObject(teamSpace(env, id, 1), (_: SyncSpace, s) => void s.storage.sql.exec("UPDATE meta SET v = ? WHERE k = 'stored_bytes'", String(MAX_SPACE_BYTES)));
    await ada.note("notes/b.md", "b", { join: 1 });
    await ada.remove("notes/a.md", await sha256("a"));
    await ada.deliver();
    expect(await live(id)).toEqual([]);
    expect((await ada.sync()).waiting).toEqual({ copies: 1, withdrawals: 0, reason: "team_space_full" });
  });

  it("never forgets a withdrawal, however long it waits", async () => {
    const { id, ada } = await pair();
    await ada.note("notes/a.md", "a", { join: 1 });
    await ada.deliver();
    await ada.remove("notes/a.md", await sha256("a"));
    await runInDurableObject(ada.own, async (i: SyncSpace, s) => {
      s.storage.sql.exec("UPDATE records SET updated_at = updated_at - ?", TOMBSTONE_TTL_MS + 1000);
      s.storage.sql.exec("UPDATE meta SET v = ? WHERE k = 'outbox_at'", String(Date.now() + 60_000));
      await i.alarm();
      expect(s.storage.sql.exec("SELECT 1 FROM records").toArray()).toHaveLength(1);
      s.storage.sql.exec("UPDATE meta SET v = '0' WHERE k = 'outbox_at'");
      await i.alarm();
      await i.alarm();
      expect(s.storage.sql.exec("SELECT 1 FROM records").toArray()).toHaveLength(0);
    });
    expect(await live(id)).toEqual([]);
  });

  it("sends many notes in several calls", async () => {
    const { id, ada, ben } = await pair();
    const big = "x".repeat(900_000);
    for (let i = 0; i < 6; i++) await ada.note(`notes/big-${i}.md`, `${i}${big}`, { join: 1 });
    await ada.push(...(await Promise.all(Array.from({ length: 450 }, async (_, i) => ({ key: `notes/${i}.md`, kind: "note", visibility: "team", base: null, hash: await sha256(`${i}`), body: `${i}`, join: 1 })))));
    await ada.deliver();
    expect(await outbox(ada)).toEqual([]);
    expect(await live(id)).toHaveLength(456);
    expect(Object.keys(await ben.sees())).toHaveLength(456);
    expect(logged).not.toHaveBeenCalled();
  });
});

describe("the plan of a repository", () => {
  it("shows on the account of everyone who can push, until it ends or they cannot", async () => {
    const { id, name, ada, ben } = await pair({ join: false });
    const paid = async (p: Person) => (await call("/v1/dash/me", { cookie: p.session.cookie })).body.repository_pro;
    for (const p of [ada, ben]) expect(await paid(p)).toEqual([{ id, name }]);
    await run("UPDATE repo_access SET permission = 'read' WHERE account_id = ?", ben.id);
    expect(await paid(ben)).toEqual([]);
    const installation = "WHERE installation_id = (SELECT installation_id FROM repositories WHERE id = ?)";
    await run(`UPDATE installations SET suspended_at = 1 ${installation}`, id);
    expect(await paid(ada)).toEqual([]);
    await run(`UPDATE installations SET suspended_at = NULL ${installation}`, id);
    expect(await paid(ada)).toEqual([{ id, name }]);
    await run("UPDATE entitlements SET ends_at = ? WHERE owner_id = ?", Date.now() - 1, id);
    expect(await paid(ada)).toEqual([]);
  });
});

describe("the team part of an answer", () => {
  it("tells about a team sync that the person has not joined, and nothing where there is none", async () => {
    const { id, name, ada, ben } = await pair({ join: false });
    expect(await ada.sync()).toBeUndefined();
    await ben.act("on");
    await ben.act("join");
    expect(await ada.sync()).toEqual({ state: "none", reason: "not_joined", repository: name, repository_id: id, join: null, message: expect.any(String) });
    const plain = await call(`/v1/spaces/${ada.project}/changes?since=0`, { bearer: ada.device.token });
    expect(plain.body.team).toBeUndefined();
  });

  it("comes in pages after the own records, and sends nothing twice", async () => {
    const { ada, ben } = await pair();
    for (let i = 0; i < 5; i++) await ada.note(`notes/a${i}.md`, `${i}`, { join: 1 });
    for (let i = 0; i < 3; i++) await ben.note(`notes/b${i}.md`, `${i}`, { join: 1 });
    await ada.deliver();
    await ben.sync(2);
    expect(ben.overlay.size).toBe(5);
    expect(await ben.sync()).toMatchObject({ state: "on", changes: [], more: false, reset: false });
  });

  it("starts from the beginning after a new team space, and when deletes were forgotten", async () => {
    const { id, ada, ben } = await pair();
    await ada.note("notes/a.md", "a", { join: 1 });
    await ada.deliver();
    await ben.sync();
    await runInDurableObject(teamSpace(env, id, 1), (_: SyncSpace, s) => {
      s.storage.sql.exec("DELETE FROM records");
      s.storage.sql.exec("UPDATE meta SET v = '5' WHERE k IN ('last_seq', 'purged_seq')");
    });
    expect(await ben.sees()).toEqual({});
    ben.overlay.set("notes/left-over.md", "x");
    await ada.act("off", { delete_notes: true });
    for (const [p, a] of [[ada, "on"], [ada, "join"], [ben, "join"]] as const) await p.act(a);
    expect(await ben.sync()).toMatchObject({ cursor: "2.0.0", reset: true });
    expect(ben.overlay.size).toBe(0);
  });

  it("reads a space that forgot deletes to its end, and starts again only for deletes it can have missed", async () => {
    const { id, ada, ben } = await pair();
    for (let i = 0; i < 5; i++) await ada.note(`notes/a${i}.md`, `${i}`, { join: 1 });
    await ada.deliver();
    const purged = (seq: number) => runInDurableObject(teamSpace(env, id, 1), (_: SyncSpace, s) => void s.storage.sql.exec("UPDATE meta SET v = ? WHERE k IN ('last_seq', 'purged_seq')", String(seq)));
    const read = async (limit: number) => {
      const { body } = await call(`/v1/spaces/${ben.project}/changes?since=${ben.since}&team_since=${ben.cursor}&limit=${limit}`, { bearer: ben.device.token });
      ben.cursor = body.team.cursor;
      return { reset: body.team.reset, more: body.team.more, keys: body.team.changes.map((c: { key: string }) => c.key) };
    };
    await purged(50);
    expect(await read(2)).toEqual({ reset: true, more: true, keys: ["notes/a0.md", "notes/a1.md"] });
    expect(await read(2)).toEqual({ reset: false, more: true, keys: ["notes/a2.md", "notes/a3.md"] });
    expect(await read(2)).toEqual({ reset: false, more: false, keys: ["notes/a4.md"] });
    expect(await read(2)).toEqual({ reset: false, more: false, keys: [] });
    await purged(60);
    expect(await read(2)).toMatchObject({ reset: true, more: true });
    await purged(70);
    expect(await read(9)).toMatchObject({ reset: true, more: false });
  });

  it("keeps the notes of the others during a pause, and takes them away after a removal", async () => {
    const { id, ada, ben } = await pair();
    await ada.note("notes/a.md", "a", { join: 1 });
    await ada.deliver();
    await ben.sync();
    await run("UPDATE repositories SET frozen_reason = 'new_owner' WHERE id = ?", id);
    expect(await ben.sync()).toMatchObject({ state: "paused", reason: "frozen" });
    expect(ben.overlay.size).toBe(1);
    await run("UPDATE repositories SET frozen_reason = NULL WHERE id = ?", id);
    await ada.act(`people/${ben.id}/remove`);
    await grantPro("account", ben.id);
    expect(await ben.sync()).toMatchObject({ state: "none", reason: "removed", join: null });
    expect(ben.overlay.size).toBe(0);
  });

  it("carries what somebody works on now, until they leave", async () => {
    const { id, ada, ben } = await pair();
    const show = async (body: string) => call(`/v1/spaces/${ada.project}/presence`, { json: { body, hash: await sha256(body) }, bearer: ada.device.token });
    expect((await show("one")).status).toBe(200);
    expect((await show("two")).status).toBe(200);
    expect(await ben.sees()).toEqual({ [`presence/${ada.device.deviceId}`]: "two" });
    expect((await show(`Ref: ${THREAD}\nthree`)).status).toBe(200);
    expect(await ben.sees()).toEqual({ [`presence/${ada.device.deviceId}`]: "three" });
    expect((await call(`/v1/spaces/${ada.project}/presence`, { json: { body: "x", hash: await sha256("y") }, bearer: ada.device.token })).status).toBe(400);
    await ada.act("leave");
    expect((await show("four")).body.error.code).toBe("team_not_joined");
    expect(await ben.sees()).toEqual({});
    expect((await stored(id)).every((r) => r.body === null)).toBe(true);
  });
});

describe("a leave that finishes late", () => {
  it("takes back the notes of the join it ended, and nothing of a newer one", async () => {
    const { id, ada } = await pair();
    await ada.note("notes/old.md", "old", { join: 1 });
    await ada.deliver();
    // The person joins again and shares while the first request is still at the team space.
    const real = SyncSpace.prototype.closeAuthor;
    vi.spyOn(SyncSpace.prototype, "closeAuthor").mockImplementationOnce(async function (this: SyncSpace, ...args) {
      await real.apply(this, args);
      const author = { accountId: ada.id, deviceId: "dev" };
      const copy = async (key: string, kind: string) => ({ key, kind, hash: await sha256(key), body: key, seq: 99 });
      expect(await this.copyIn(author, 3, [await copy("notes/new.md", "note"), await copy("presence/dev", "presence")])).toEqual(["ok", "ok"]);
    });
    expect((await ada.act("leave", { withdraw: true })).status).toBe(200);
    expect((await live(id)).sort()).toEqual(["notes/new.md", "presence/dev"]);
    // The late end of the second join does not touch the presence of the third.
    await teamSpace(env, id, 1).closeAuthor(ada.id, 3);
    expect((await live(id)).sort()).toEqual(["notes/new.md", "presence/dev"]);
  });

  it("ends only its own join when the person joined, shared and left again meanwhile", async () => {
    const { id, ada } = await pair();
    await ada.note("notes/old.md", "old", { join: 1 });
    await ada.deliver();
    const real = SyncSpace.prototype.closeAuthor;
    vi.spyOn(SyncSpace.prototype, "closeAuthor").mockImplementationOnce(async function (this: SyncSpace, ...args) {
      expect((await ada.act("join")).status).toBe(200);
      await ada.note("notes/new.md", "new", { join: 3 });
      await ada.deliver();
      expect((await ada.act("leave")).status).toBe(200);
      await real.apply(this, args);
    });
    expect((await ada.act("leave", { withdraw: true })).status).toBe(200);
    expect(await live(id)).toEqual(["notes/new.md"]);
  });

  it("reads its own join together with the change", async () => {
    const { id, ada } = await pair();
    await ada.note("notes/old.md", "old", { join: 1 });
    await ada.deliver();
    // Everything that this request asks the database after its change comes after the second leave.
    let changed = false;
    const later = async () => {
      changed = true;
      await ada.act("join");
      await ada.note("notes/new.md", "new", { join: 3 });
      await ada.deliver();
      await ada.act("leave");
    };
    const isChange = (sql: string) => sql.startsWith("UPDATE memberships SET status = 'left'");
    const slow = new Proxy(env.DB, {
      get(t, p) {
        if (p === "prepare")
          return (sql: string) => {
            const statement = t.prepare(sql);
            if (changed || !isChange(sql)) return statement;
            return { bind: (...v: unknown[]) => Object.assign(statement.bind(...v), { run: async () => (await statement.bind(...v).run(), await later()) }) };
          };
        if (p === "batch")
          return async (statements: D1PreparedStatement[]) => {
            const results = await t.batch(statements);
            if (!changed) await later();
            return results;
          };
        const v = Reflect.get(t, p, t);
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
    const res = await call(`/v1/dash/repositories/${id}/team/leave`, { json: { withdraw: true }, cookie: ada.session.cookie, env: { ...env, DB: slow } as Env });
    expect(res.status).toBe(200);
    expect(changed).toBe(true);
    expect(await live(id)).toEqual(["notes/new.md"]);
  });
});

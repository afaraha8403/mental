import { describe, expect, it } from "vitest";
import { noteRow, noteText } from "../src/note-text";
import { account, call, change, newProject, push } from "./helpers";

const note = (title: string, extra = "") => `---\ntype: Note\ntitle: ${title}\n${extra}timestamp: 2026-03-02T10:00:00.000Z\n---\n\n# ${title}\n`;

describe("GET /v1/dash/projects/:id/notes", () => {
  it("lists the person's own notes, the last written first, without status, presence or deleted ones", async () => {
    const { session, device } = await account();
    const id = await newProject(device.token);
    const gone = await change({ key: "notes/gone.md", kind: "note", body: note("Gone") });
    const sent = await push(device.token, id, [
      await change({ key: "a".repeat(64), body: "2026-03-01\n09:00 — First hop\nResume: next" }),
      await change({ key: "status/current.md", kind: "status", body: "---\ntitle: Status\n---\n" }),
      await change({ key: "presence", kind: "presence", body: "{}" }),
      gone,
      await change({ key: "decisions/x.md", kind: "decision", visibility: "private", body: note('"Use \\"x\\": yes"', "status: accepted\n") }),
    ]);
    expect(sent.status).toBe(200);
    await push(device.token, id, [await change({ key: "notes/gone.md", kind: "note", base: gone.hash, deleted: true })]);

    const res = await call(`/v1/dash/projects/${id}/notes`, { cookie: session.cookie });
    expect(res.body).toMatchObject({
      ok: true,
      next: null,
      notes: [
        { key: "decisions/x.md", kind: "decision", title: 'Use "x": yes', status: "accepted", at: "2026-03-02T10:00:00.000Z", sharing: "private" },
        { key: "a".repeat(64), kind: "hop", title: "09:00 — First hop", status: null, at: "2026-03-01", sharing: null, excerpt: "Next step: next" },
      ],
      summary: { total: 2, kinds: { hop: 1, decision: 1 }, statuses: { accepted: 1 } },
    });
  });

  it("goes through all of them in pages, each note once", async () => {
    const { session, device } = await account();
    const id = await newProject(device.token);
    await push(device.token, id, await Promise.all(Array.from({ length: 120 }, (_, i) => change({ key: `notes/n${i}.md`, kind: "note", body: note(`N${i}`) }))));
    const titles: string[] = [];
    const sizes: number[] = [];
    for (let query = ""; ; ) {
      const { body } = await call(`/v1/dash/projects/${id}/notes${query}`, { cookie: session.cookie });
      titles.push(...body.notes.map((n: { title: string }) => n.title));
      sizes.push(body.notes.length);
      if (body.next === null) break;
      query = `?before=${body.next}`;
    }
    expect(sizes).toEqual([50, 50, 20]);
    expect(new Set(titles).size).toBe(120);
  });

  it("sorts by the time of writing, filters, and counts what there is to filter by", async () => {
    const { session, device } = await account();
    const id = await newProject(device.token);
    const doc = (title: string, day: number, extra: string, text = "") => `---\ntitle: ${title}\n${extra}\ntimestamp: 2026-03-0${day}T10:00:00.000Z\n---\n# ${title}\n\n${text}`;
    await push(device.token, id, [
      await change({ key: "decisions/new.md", kind: "decision", body: doc("Use Postgres", 3, "status: decided\ntags: [database, orders]", "We need transactions across three tables.") }),
      await change({ key: "attention/old.md", kind: "attention", body: doc("Ask Ben", 1, "status: open\nkind: question\ntags:\n  - orders", "About the webhook.") }),
      await change({ key: "b".repeat(64), body: "2026-03-02\n09:00 — Moved the tables\nVia: codex\nPaths: a.sql\nIt took an hour.\nResume: run it" }),
    ]);
    const list = async (query = "") => (await call(`/v1/dash/projects/${id}/notes${query}`, { cookie: session.cookie })).body;
    const titles = async (query: string) => (await list(query)).notes.map((n: { title: string }) => n.title);
    const all = await list();
    expect(all.notes.map((n: { title: string }) => n.title)).toEqual(["Use Postgres", "09:00 — Moved the tables", "Ask Ben"]);
    expect(all.notes[2]).toMatchObject({ status: "open", topic: "question", tags: ["orders"], excerpt: "About the webhook." });
    expect(all.summary).toMatchObject({ total: 3, kinds: { decision: 1, attention: 1, hop: 1 }, statuses: { decided: 1, open: 1 }, tags: [{ tag: "orders", count: 2 }, { tag: "database", count: 1 }] });
    expect(await titles("?kind=decision,hop")).toEqual(["Use Postgres", "09:00 — Moved the tables"]);
    expect(await titles("?status=open")).toEqual(["Ask Ben"]);
    expect(await titles("?tag=orders")).toEqual(["Use Postgres", "Ask Ben"]);
    expect(await titles("?q=TABLES")).toEqual(["Use Postgres", "09:00 — Moved the tables"]);
    // What Mental adds by itself, and the names of the fields, are not text.
    for (const q of ["codex", "timestamp"]) expect(await titles(`?q=${q}`)).toEqual([]);

    const text = async (key: string) => (await call(`/v1/dash/projects/${id}/note?key=${encodeURIComponent(key)}`, { cookie: session.cookie })).body;
    expect(await text("b".repeat(64))).toMatchObject({ text: "It took an hour.", via: "codex", paths: ["a.sql"], resume: "run it" });
    expect(await text("decisions/new.md")).toMatchObject({ text: "We need transactions across three tables.", note: { title: "Use Postgres" } });
    expect((await call(`/v1/dash/projects/${id}/note?key=nope`, { cookie: session.cookie })).status).toBe(404);
    expect((await call(`/v1/dash/projects/${id}/note?key=decisions/new.md`, { cookie: (await account()).session.cookie })).status).toBe(403);
  });

  it("answers only the owner of the project", async () => {
    const { session, device } = await account();
    const id = await newProject(device.token);
    const other = await account();
    expect((await call(`/v1/dash/projects/${id}/notes`)).status).toBe(401);
    expect((await call(`/v1/dash/projects/${id}/notes`, { cookie: other.session.cookie })).status).toBe(403);
    expect((await call(`/v1/dash/projects/${id}/notes?before=x`, { cookie: session.cookie })).status).toBe(400);
  });
});

describe("noteRow", () => {
  const at = Date.UTC(2026, 0, 5);
  const row = (head: string, key = "notes/my-file.md", kind = "note") => noteRow({ key, kind, updated_at: at }, head);

  it("falls back to the file name and the time of the sync when a person removed the frontmatter", () => {
    expect(row("# Just text\ntitle: not frontmatter")).toEqual({ key: "notes/my-file.md", kind: "note", title: "my-file", status: null, at: "2026-01-05T00:00:00.000Z", written_at: at, tags: [], topic: null, excerpt: "title: not frontmatter" });
    expect(row("---\n---\ntitle: body line")).toMatchObject({ title: "my-file" });
    for (const day of ["2026-13-01", "2026-02-30", "0000-00-00"]) expect(row(`${day}\n09:00 — Work`, "k", "hop").at).toBe("2026-01-05T00:00:00.000Z");
    expect(row("nonsense", "k", "hop")).toMatchObject({ title: "Journal entry", at: "2026-01-05T00:00:00.000Z" });
  });

  it("shows the text of a table and of a task list without their marks", () => {
    expect(row("---\ntitle: T\n---\n# T\n\n| Option | Cost |\n| --- | :-: |\n| a \\| b | **One** column |\n\n- [x] done\n- [ ] not a | pipe").excerpt).toBe("Option · Cost a | b · One column done not a · pipe");
  });

  it("reads 1 MiB of anything in a moment", () => {
    for (const part of ["\n", " ", "|", "-", "- ", "[", "[a](", "> ", "`", "#", "1.", "---\n", "title: ", "tags:\n- "]) {
      const text = part.repeat(Math.ceil(2 ** 20 / part.length));
      const start = performance.now();
      for (const body of [text, `---\n${text}\n---\n${text}x`]) {
        noteRow({ key: "k", kind: "note", updated_at: at }, body, ["x"]);
        noteText("note", body);
        noteText("hop", body);
      }
      expect(performance.now() - start, JSON.stringify(part)).toBeLessThan(1500);
    }
  });

  it("reads frontmatter with a byte order mark, Windows line ends, single quotes, a comment, and one that was cut off", () => {
    expect(row("\uFEFF---\r\ntitle: 'It works'\r\nstatus: open # soon\r\n---\r\nbody")).toMatchObject({ title: "It works", status: "open" });
    expect(row(`---\ntitle: Long\ntags: ${"a".repeat(8000)}`.slice(0, 8000))).toMatchObject({ title: "Long" });
    expect(row(`---\ntitle: T\ndescription: ${"a".repeat(2200)}\nstatus: open\nstatus: decided\n---\n`)).toMatchObject({ status: "decided" });
    expect(row('---\ntitle: "never closed\n---\n')).toMatchObject({ title: "never closed" });
  });
});

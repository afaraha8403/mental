import { describe, expect, it } from "vitest";
import { noteRow } from "../src/notes";
import { account, addToTeam, call, change, createTeam, createTeamProject, newProject, push } from "./helpers";

const note = (title: string, extra = "") => `---\ntype: Note\ntitle: ${title}\n${extra}timestamp: 2026-03-02T10:00:00.000Z\n---\n\n# ${title}\n`;

describe("GET /v1/dash/projects/:id/notes", () => {
  it("lists the person's own notes, the last synced first, without status, presence or deleted ones", async () => {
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
    expect(res.body).toEqual({
      ok: true,
      next: null,
      notes: [
        { key: "decisions/x.md", kind: "decision", title: 'Use "x": yes', status: "accepted", at: "2026-03-02T10:00:00.000Z" },
        { key: "a".repeat(64), kind: "hop", title: "09:00 — First hop", status: null, at: "2026-03-01" },
      ],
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

  it("answers only the owner of a personal project", async () => {
    const { session, device } = await account();
    const id = await newProject(device.token);
    const other = await account();
    expect((await call(`/v1/dash/projects/${id}/notes`)).status).toBe(401);
    expect((await call(`/v1/dash/projects/${id}/notes`, { cookie: other.session.cookie })).status).toBe(403);
    expect((await call(`/v1/dash/projects/${id}/notes?before=x`, { cookie: session.cookie })).status).toBe(400);
    const team = await createTeam(session);
    await addToTeam(team, other.session.accountId);
    const shared = await createTeamProject(session, team);
    expect((await call(`/v1/dash/projects/${shared}/notes`, { cookie: other.session.cookie })).status).toBe(403);
  });
});

describe("noteRow", () => {
  const at = Date.UTC(2026, 0, 5);
  const row = (head: string, key = "notes/my-file.md", kind = "note") => noteRow({ key, kind, seq: 1, updated_at: at, marked_private: 0, shared_from: null, head });

  it("falls back to the file name and the time of the sync when a person removed the frontmatter", () => {
    expect(row("# Just text\ntitle: not frontmatter")).toEqual({ key: "notes/my-file.md", kind: "note", title: "my-file", status: null, at: "2026-01-05T00:00:00.000Z" });
    expect(row("---\n---\ntitle: body line")).toMatchObject({ title: "my-file" });
    for (const day of ["2026-13-01", "2026-02-30", "0000-00-00"]) expect(row(`${day}\n09:00 — Work`, "k", "hop").at).toBe("2026-01-05T00:00:00.000Z");
    expect(row("nonsense", "k", "hop")).toMatchObject({ title: "Journal entry", at: "2026-01-05T00:00:00.000Z" });
  });

  it("reads frontmatter with a byte order mark, Windows line ends, single quotes, a comment, and one that was cut off", () => {
    expect(row("\uFEFF---\r\ntitle: 'It works'\r\nstatus: open # soon\r\n---\r\nbody")).toMatchObject({ title: "It works", status: "open" });
    expect(row(`---\ntitle: Long\ntags: ${"a".repeat(8000)}`.slice(0, 8000))).toMatchObject({ title: "Long" });
    expect(row(`---\ntitle: T\ndescription: ${"a".repeat(2200)}\nstatus: open\nstatus: decided\n---\n`)).toMatchObject({ status: "decided" });
    expect(row('---\ntitle: "never closed\n---\n')).toMatchObject({ title: "never closed" });
  });
});

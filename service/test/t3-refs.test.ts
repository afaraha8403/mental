import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "../src/crypto";
import type { SyncSpace } from "../src/sync-space";
import { withoutT3Refs } from "../src/t3-refs";
import { account, admit, change, createTeam, createTeamProject, pull, push } from "./helpers";

const LINK = "https://app.t3.codes/threads/11111111-2222-3333-4444-555555555555/thread-abc";
const spaceOf = (id: string) => env.SYNC_SPACE.get(env.SYNC_SPACE.idFromName(id)) as DurableObjectStub<SyncSpace>;

async function pair() {
  const owner = await account();
  const teamId = await createTeam(owner.session);
  const project = await createTeamProject(owner.session, teamId);
  const mate = await account();
  await admit(teamId, project, mate.session.accountId);
  const seen = async (who = mate, since = 0) => (await pull(who.device.token, project, `?since=${since}`)).body.changes as any[];
  return { owner, mate, project, seen };
}

/** A journal entry as the CLI sends it: the key is the hash of the body. */
async function hop(rest: string) {
  const body = `2026-12-25\n15:09 — Parked\n${rest}`;
  return change({ key: await sha256Hex(new TextEncoder().encode(body)), kind: "hop", visibility: "team", body }) as Promise<{ key: string; kind: string; visibility: string; base: string | null; hash: string; body: string }>;
}
const gone = (c: { key: string; hash: string }, visibility = "team") => change({ key: c.key, kind: "hop", visibility, base: c.hash, deleted: true });

describe("T3 thread links", () => {
  it("a teammate gets the entry without the link, under the hash of what they get; the author keeps it", async () => {
    const { owner, project, seen } = await pair();
    const linked = await hop(`Via: cli\nRef: https://example.com/spec\nRef:\t ${LINK}\nRef: ${LINK}`);
    await push(owner.device.token, project, [linked]);
    const plain = await hop("Via: cli\nRef: https://example.com/spec");
    expect(await seen()).toMatchObject([{ key: plain.key, hash: plain.key, body: plain.body, deleted: false }]);
    expect(await seen(owner)).toMatchObject([{ key: linked.key, hash: linked.hash, body: linked.body }]);
  });

  it("a teammate gets a decision without the link in its refs", async () => {
    const { owner, project, seen } = await pair();
    const text = (refs: string) => `---\ntype: Decision\ntitle: Use z\n${refs}---\n\n# Use z\n`;
    await push(owner.device.token, project, [
      await change({ key: "decisions/a.md", kind: "decision", visibility: "team", body: text(`refs: ["${LINK}", "https://example.com/a,b"]\n`) }),
      await change({ key: "attention/b.md", kind: "attention", visibility: "team", body: text(`refs: ["${LINK}"]\n`) }),
    ]);
    const [a, b] = await seen();
    expect(a.body).toBe(text(`refs: ["https://example.com/a,b"]\n`));
    expect(b.body).toBe(text(""));
    for (const c of [a, b]) expect(c.hash).toBe(await sha256Hex(new TextEncoder().encode(c.body)));
    expect(a.key).toBe("decisions/a.md");
  });

  it("a delete and a withdrawal name the entry that the teammate holds", async () => {
    const { owner, project, seen } = await pair();
    const one = await hop(`One\nRef: ${LINK}`);
    const two = await hop(`Two\nRef: ${LINK}`);
    await push(owner.device.token, project, [one, two]);
    const held = (await seen()).map((c) => c.key);
    await push(owner.device.token, project, [await gone(one), { ...two, visibility: "private", base: two.hash }]);
    const after = await seen();
    expect(after.map((c) => [c.key, c.deleted, c.hash, c.body])).toEqual(held.map((key) => [key, true, "-", null]));
    expect(await seen(owner)).toMatchObject([{ key: one.key, deleted: true }, { key: two.key, visibility: "private", body: two.body }]);
  });

  it("removing the link from an entry does not take the entry away from the teammate", async () => {
    const { owner, project, seen } = await pair();
    const linked = await hop(`Same\nRef: ${LINK}`);
    const plain = await hop("Same");
    await push(owner.device.token, project, [linked]);
    await push(owner.device.token, project, [plain, await gone(linked)]);
    expect(await seen()).toMatchObject([{ key: plain.key, deleted: false }]);
    // The other way round: the link is added to an entry that had none.
    await push(owner.device.token, project, [{ ...linked, base: "-" }, await gone(plain)]);
    expect(await seen()).toMatchObject([{ key: plain.key, deleted: false, body: plain.body }]);
    // When the last one goes, the teammate hears it.
    await push(owner.device.token, project, [await gone(linked)]);
    expect((await seen()).every((c) => c.key === plain.key && c.deleted)).toBe(true);
  });

  it("an account that is erased takes its linked entries away too", async () => {
    const { owner, project, seen } = await pair();
    await push(owner.device.token, project, [await hop(`Same\nRef: ${LINK}`)]);
    const [held] = await seen();
    await spaceOf(project).eraseAuthor(owner.session.accountId);
    expect(await seen()).toMatchObject([{ key: held.key, deleted: true }]);
  });

  it("a page that is full of quiet withdrawals does not end the reading early", async () => {
    const stub = spaceOf(`space-quiet-${crypto.randomUUID()}`);
    const author = { accountId: "a", deviceId: "d" };
    const peer = { accountId: "b", deviceId: "e" };
    const pairs = await Promise.all(["A", "B", "C"].map(async (t) => [await hop(t), await hop(`${t}\nRef: ${LINK}`)]));
    const others = await Promise.all(Array.from({ length: 6 }, (_, i) => hop(`Other ${i}`)));
    await stub.push(author, [...pairs.map(([, linked]) => linked), ...pairs.map(([plain]) => plain), ...others]);
    const hide = (c: { hash: string }) => ({ ...c, visibility: "private", base: c.hash });
    const { last_seq: start } = await stub.push(author, []);
    // Each linked entry goes, but the teammate still has the same text from its twin.
    await stub.push(author, [...pairs.map(([, linked]) => hide(linked)), ...others.map(hide)]);
    for (const limit of [1, 2, 4, 5, 100]) {
      const got: string[] = [];
      for (let since = start, more = true; more; ) {
        const page = await stub.changes(peer, since, limit);
        got.push(...page.changes.map((c) => c.key));
        ({ last_seq: since, more } = page);
      }
      expect(got, `pages of ${limit}`).toEqual(others.map((c) => c.key));
    }
  });

  it("covers entries that were stored before links were taken out", async () => {
    const stub = spaceOf("space-before-t3-refs");
    const body = `2026-12-25\n15:09 — Parked\nOld\nRef: ${LINK}`;
    await runInDurableObject(stub, (instance: SyncSpace, state) => {
      const sql = state.storage.sql;
      for (const table of ["authors", "outbox"]) sql.exec(`DROP TABLE ${table}`);
      for (const column of ["source_generation", "source_seq", "shared_from"]) sql.exec(`ALTER TABLE records DROP COLUMN ${column}`);
      sql.exec("DELETE FROM meta WHERE k = 'marks_from'");
      sql.exec("DROP INDEX records_shared");
      sql.exec("ALTER TABLE records DROP COLUMN shared_hash");
      sql.exec("ALTER TABLE retractions DROP COLUMN shared_hash");
      sql.exec("UPDATE meta SET v = '5' WHERE k = 'schema_version'");
      sql.exec("UPDATE meta SET v = '1' WHERE k = 'last_seq'");
      sql.exec("INSERT INTO records (author_id, key, kind, visibility, hash, body, seq, device_id, updated_at) VALUES ('a', 'k', 'hop', 'team', 'h', ?, 1, 'd', 1)", body);
      (instance as unknown as { migrate(): void }).migrate();
    });
    const { changes, last_seq, purged_seq } = await stub.changes({ accountId: "b", deviceId: "d" }, 0, 10);
    // Whoever has read the old form reads once more from zero: a later delete no longer names that form.
    expect(purged_seq).toBeGreaterThan(1);
    expect(last_seq).toBe(purged_seq);
    const plain = await hop("Old");
    expect(changes).toMatchObject([{ key: plain.key, hash: plain.key, body: plain.body }]);
  });

  it.each(["  Via: import other\nX", "  ## Not a heading\nX"])("keeps the first line of an entry harmless when the link stood above it: %j", (rest) => {
    const shared = withoutT3Refs("hop", `2026-12-25\n15:09 — Parked\nRef: ${LINK}\n${rest}`);
    expect(shared).toBe(`2026-12-25\n15:09 — Parked\nRef: T3 Code thread\n${rest}`);
  });

  it("takes out every form of an added link and nothing else", () => {
    const doc = (front: string, body = "# T\n") => `---\ntitle: T\n${front}---\n${body}`;
    for (const [from, to] of [
      [doc(`refs: ['${LINK}']\n`), doc("")],
      [doc(`refs: ${LINK}\n`), doc("")],
      [doc(`refs: [https://a.example, ${LINK}, https://b.example]\n`), doc("refs: [https://a.example, https://b.example]\n")],
      [doc(`refs:\n  - ${LINK}\n  - https://a.example\n`), doc("refs:\n  - https://a.example\n")],
      [doc(`refs: ["${LINK}"]\n`).replaceAll("\n", "\r\n"), doc("").replaceAll("\n", "\r\n")],
      [doc("", `# T\nRef: ${LINK}\nText\n`), doc("", "# T\nText\n")],
    ]) expect(withoutT3Refs("note", from)).toBe(to);
    expect(withoutT3Refs("note", doc(`refs: [\n  "${LINK}",\n  "https://a.example"\n]\n`))).toBe(doc(`refs: [\n  "https://a.example"\n]\n`));
    for (const [from, to] of [
      [`refs: []\nrefs: ["${LINK}"]\n`, "refs: []\n"],
      [`refs: ["${LINK}"] # [auto]\n`, ""],
      [`refs: ["${LINK}", "https://a.example/[x]"] # [auto]\n`, `refs: ["https://a.example/[x]"] # [auto]\n`],
      [`refs: [it's, ${LINK}]\n`, "refs: [it's]\n"],
      [`refs:\n  -\n    ${LINK}\n  - https://a.example\n`, "refs:\n  - https://a.example\n"],
      // Mental writes a path without quotes when it only has a bracket inside.
      [`refs: [src/app/[id]/page.tsx, "${LINK}"]\n`, "refs: [src/app/[id]/page.tsx]\n"],
      [`refs: ["${LINK}", a/[id]]\n`, "refs: [a/[id]]\n"],
      [`refs: ["${LINK}"]\n  visibility: private\nstatus: open\n`, "  visibility: private\nstatus: open\n"],
      [`refs: [ # [x]\n  "${LINK}",\n  a\n]\n`, `refs: [ # [x]\n  "T3 Code thread",\n  a\n]\n`],
      [`refs: [\n"src/a.ts",\n"${LINK}"\n]\n`, `refs: [\n"src/a.ts"\n]\n`],
      [`refs:\n  -\n    note: see spec\n  - ${LINK}\n`, "refs:\n  -\n    note: see spec\n"],
      [`refs: ["see ${LINK}", "src/a.ts"]\n`, `refs: ["see T3 Code thread", "src/a.ts"]\n`],
      [`refs: ['see ${LINK}', a]\n`, "refs: ['see T3 Code thread', a]\n"],
      [`refs: ["${LINK}'s-end", a]\n`, "refs: [a]\n"],
      [`links:\n  - ${LINK}\n  - https://a.example\nsee: ${LINK}\n`, "links:\n  - https://a.example\nsee: T3 Code thread\n"],
      [`refs:\n  - ${LINK}\ntags: [a]\n`, "tags: [a]\n"],
      [`refs:\n# why\n- ${LINK}\n- a\n`, "refs:\n# why\n- a\n"],
      [`refs: ["${LINK}", "${LINK}"]\n`, ""],
    ]) expect(withoutT3Refs("note", doc(from))).toBe(doc(to));
    // Hostile text costs no more than its length.
    const long = [`${'"\\"'.repeat(200_000)}, `, `a${" ".repeat(400_000)}`, ",".repeat(400_000), "[".repeat(400_000)];
    for (const filler of long) expect(withoutT3Refs("note", doc(`refs: [${filler}, ${LINK}]\n`))).not.toContain(LINK);
    // What a person wrote into the text is theirs.
    // Without any field the front matter would no longer end where it did.
    expect(withoutT3Refs("note", `---\nrefs: ["${LINK}"]\n---\n\nText\n\n---\n\nMore\n`)).toBe("---\nrefs: []\n---\n\nText\n\n---\n\nMore\n");
    const prose = doc("", `# T\nSee ${LINK} for why.\nrefs: ["${LINK}"]\n`);
    expect(withoutT3Refs("note", prose)).toBe(prose);
  });
});

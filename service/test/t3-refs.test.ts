import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "../src/crypto";
import type { SyncSpace } from "../src/sync-space";
import { withoutT3Refs } from "../src/t3-refs";

const LINK = "https://app.t3.codes/threads/11111111-2222-3333-4444-555555555555/thread-abc";
const spaceOf = (id: string) => env.SYNC_SPACE.get(env.SYNC_SPACE.idFromName(id)) as DurableObjectStub<SyncSpace>;

describe("T3 thread links", () => {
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
    const { last_seq, purged_seq } = await stub.changes({ accountId: "a", deviceId: "d" }, 0, 10);
    // Whoever has read the old form reads once more from zero: a later delete no longer names that form.
    expect(purged_seq).toBeGreaterThan(1);
    expect(last_seq).toBe(purged_seq);
    const [{ shared_hash }] = await runInDurableObject(stub, (_, state) => state.storage.sql.exec("SELECT shared_hash FROM records").toArray());
    expect(shared_hash).toBe(await sha256Hex("2026-12-25\n15:09 — Parked\nOld"));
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

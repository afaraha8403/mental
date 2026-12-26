import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "../src/crypto";
import type { SyncSpace } from "../src/sync-space";

const namespace = env.SYNC_SPACE as DurableObjectNamespace<SyncSpace>;

describe("SyncSpace", () => {
  it("migrates to schema version 7 on first use", async () => {
    const stub = namespace.get(namespace.idFromName("space-version"));
    expect(await stub.schemaVersion()).toBe(7);
  });

  it("seeds last_seq and rejects an unknown record kind", async () => {
    const stub = namespace.get(namespace.idFromName("space-kind"));
    await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      expect(sql.exec("SELECT v FROM meta WHERE k = 'last_seq'").one().v).toBe("0");
      const insert = (kind: string) =>
        sql.exec(
          "INSERT INTO records (author_id, key, kind, visibility, hash, seq, device_id, updated_at) VALUES ('a', ?, ?, 'team', 'h', 1, 'd', 1)",
          `k-${kind}`,
          kind,
        );
      insert("hop");
      expect(() => insert("journal")).toThrow(/CHECK/i);
    });
  });

  it("erases an author under increasing numbers, so that a reader in pages misses nothing", async () => {
    const stub = namespace.get(namespace.idFromName("team:erase"));
    const names = ["a", "b", "c", "d"];
    const copies = await Promise.all(names.map(async (key, i) => ({ key, kind: "note", hash: await sha256Hex(key), body: key, seq: i + 1 })));
    await stub.copyIn({ accountId: "author", deviceId: "" }, 1, copies);
    let since = (await stub.teamChanges("reader", 0, 10, 1000, true)).last_seq;
    expect(await stub.eraseAuthor("author", 2)).toBe(4);
    const gone: string[] = [];
    for (let more = true; more; ) {
      const page = await stub.teamChanges("reader", since, 1, 1000, true);
      gone.push(...page.changes.filter((c) => c.deleted).map((c) => c.key));
      ({ last_seq: since, more } = page);
    }
    expect(gone).toEqual(names);
  });
});

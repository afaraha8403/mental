import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { SyncSpace } from "../src/sync-space";

const namespace = env.SYNC_SPACE as DurableObjectNamespace<SyncSpace>;

describe("SyncSpace", () => {
  it("migrates to schema version 3 on first use", async () => {
    const stub = namespace.get(namespace.idFromName("space-version"));
    expect(await stub.schemaVersion()).toBe(3);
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
});

import { type Ctx, requireSession } from "./auth";
import { ApiError } from "./http";
import { liveSpace, spaceStub } from "./spaces";
import type { ChangeRecord } from "./sync-space";

/** Records per page asked from a space. The space also stops a page at its byte budget. */
const PAGE_LIMIT = 1000;

/** Exports one account may start per window. A full export reads every space, so it is expensive. */
const EXPORTS_PER_WINDOW = 5;
const EXPORT_WINDOW_MS = 60 * 60 * 1000;

interface ExportProject {
  id: string;
  name: string;
  kind: string;
  owner_type: string;
  created_at: number;
  owned: number;
}

/**
 * GET /v1/dash/export: everything the account has in Mental Pro as one JSON
 * file, `{ account, exported_at, projects: [{ project, records }] }`.
 *
 * Records are paged out of each space by byte budget and written to the
 * response as they arrive, so neither the Worker nor a Durable Object RPC
 * (32 MiB cap) ever holds a whole large space. Owned projects export every
 * record the account may see; team projects export only the records the
 * account wrote itself. Other authors' private records never appear.
 *
 * At most 5 exports start per account per hour (429 `rate_limited`).
 *
 * A failure after the first byte cannot change the 200 status, so it aborts the
 * stream: the download fails instead of finishing as a valid-looking short file.
 */
export async function dashExport(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  // Counted in failed_lookups (a generic scope/time counter the hourly cleanup
  // purges). The count and the insert are one statement, so parallel requests
  // cannot pass the cap together.
  const now = Date.now();
  const counted = await ctx.env.DB.prepare(
    `INSERT INTO failed_lookups (scope, at)
     SELECT ?1, ?2 WHERE (SELECT COUNT(*) FROM failed_lookups WHERE scope = ?1 AND at > ?3) < ?4`,
  )
    .bind(`export:${accountId}`, now, now - EXPORT_WINDOW_MS, EXPORTS_PER_WINDOW)
    .run();
  if (counted.meta.changes !== 1) {
    throw new ApiError(429, "rate_limited", `At most ${EXPORTS_PER_WINDOW} exports per hour. Try again later.`);
  }
  const [account, emails, projects] = await ctx.env.DB.batch([
    ctx.env.DB.prepare("SELECT id, display_name FROM accounts WHERE id = ?").bind(accountId),
    ctx.env.DB.prepare(
      "SELECT email_norm AS email, verified_at, is_primary FROM account_emails WHERE account_id = ? ORDER BY is_primary DESC, email_norm",
    ).bind(accountId),
    ctx.env.DB.prepare(
      `SELECT p.id, p.name, p.kind, p.owner_type, p.created_at,
         (p.owner_type = 'account' AND p.owner_id = ?1) AS owned
       FROM projects p
       WHERE p.deleted_at IS NULL AND (
         (p.owner_type = 'account' AND p.owner_id = ?1)
         OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.account_id = ?1 AND m.status = 'active')
       )
       ORDER BY p.created_at, p.id`,
    ).bind(accountId),
  ]);
  const origins = await ctx.env.DB.prepare(
    `SELECT o.project_id, o.origin_norm FROM project_origins o JOIN projects p ON p.id = o.project_id
     WHERE p.deleted_at IS NULL AND ((p.owner_type = 'account' AND p.owner_id = ?1)
       OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.account_id = ?1 AND m.status = 'active'))
     ORDER BY o.origin_norm`,
  )
    .bind(accountId)
    .all<{ project_id: string; origin_norm: string }>();
  const originsOf = new Map<string, string[]>();
  for (const row of origins.results) {
    originsOf.set(row.project_id, [...(originsOf.get(row.project_id) ?? []), row.origin_norm]);
  }

  const head = JSON.stringify({
    account: { ...(account.results[0] as object), emails: emails.results },
    exported_at: Date.now(),
  });
  const list = projects.results as unknown as ExportProject[];
  const encoder = new TextEncoder();
  const date = new Date().toISOString().slice(0, 10);

  // One chunk per pull: the stream asks for more only when the client has
  // drained the last one, which is what keeps memory at about one page.
  let index = -1; // project being written; -1 before the first
  let since = 0;
  let open = false; // inside a project's records array
  let wroteRecord = false;
  let started = false;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (!started) {
          started = true;
          controller.enqueue(encoder.encode(`${head.slice(0, -1)},"projects":[`));
          return;
        }
        if (!open) {
          index++;
          if (index >= list.length) {
            controller.enqueue(encoder.encode("]}"));
            controller.close();
            return;
          }
          const p = list[index];
          const project = JSON.stringify({
            id: p.id,
            name: p.name,
            kind: p.kind,
            owner_type: p.owner_type,
            created_at: p.created_at,
            origins: originsOf.get(p.id) ?? [],
          });
          controller.enqueue(
            encoder.encode(`${index > 0 ? "," : ""}{"project":${project},"records":[`),
          );
          open = true;
          since = 0;
          wroteRecord = false;
          return;
        }
        const p = list[index];
        const page = await liveSpace(
          spaceStub(ctx.env, p.id).exportPage(accountId, since, PAGE_LIMIT, !p.owned),
        );
        let text = "";
        for (const record of page.changes as ChangeRecord[]) {
          text += (wroteRecord ? "," : "") + JSON.stringify(record);
          wroteRecord = true;
        }
        if (!page.more) {
          text += "]}";
          open = false;
        } else {
          since = page.last_seq;
        }
        if (text) controller.enqueue(encoder.encode(text));
      } catch (error) {
        controller.error(error);
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="mental-export-${date}.json"`,
      "Cache-Control": "no-store",
    },
  });
}


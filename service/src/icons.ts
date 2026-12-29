import { type Ctx, requireDevice, requireSession } from "./auth";
import { sha256Hex } from "./crypto";
import { ApiError, ok, readJson } from "./http";
import { ownedProject } from "./projects";

/** Largest icon, in bytes. The CLI has the same number (bin/lib/pro-icon.mjs). */
export const MAX_ICON_BYTES = 128 * 1024;

const startsWith = (bytes: Uint8Array, magic: number[], at = 0) => magic.every((b, i) => bytes[at + i] === b);

/** The type of an image by its first bytes, or null. What the sender says about the type is not trusted. */
export function iconType(bytes: Uint8Array): string | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  if (startsWith(bytes, [0, 0, 1, 0])) return "image/x-icon";
  const head = new TextDecoder().decode(bytes.subarray(0, 2048)).replace(/^\uFEFF/, "").trimStart();
  return /^(<\?xml[^>]*>|<!--[\s\S]*?-->|<!DOCTYPE svg[^>]*>|\s)*<svg[\s>]/i.test(head) ? "image/svg+xml" : null;
}

/** SQL: the icons `i` of projects `p` that the account ?1 may see: its own, and those of people who are in a team sync with it. */
const VISIBLE = `project_icons i JOIN projects p ON p.id = i.project_id AND p.owner_type = 'account' AND p.deleted_at IS NULL
  WHERE (p.owner_id = ?1 OR EXISTS (
    SELECT 1 FROM memberships me JOIN memberships them ON them.repository_id = me.repository_id AND them.account_id = p.owner_id AND them.status = 'joined'
      JOIN team_syncs t ON t.repository_id = me.repository_id AND t.disabled_at IS NULL
    WHERE me.repository_id = p.repository_id AND me.account_id = ?1 AND me.status = 'joined'))`;

/**
 * Finds the address of the icon of a repository. The person's own icon goes before the one of a teammate, and the
 * newest before an older one.
 */
export async function iconsFor(env: Env, accountId: string): Promise<(at: { project?: string | null; repository?: string | null }) => string | null> {
  const { results } = await env.DB.prepare(`SELECT p.id, p.repository_id, i.hash FROM ${VISIBLE} ORDER BY p.owner_id = ?1, i.updated_at`)
    .bind(accountId)
    .all<{ id: string; repository_id: string | null; hash: string }>();
  const found = new Map<string, string>();
  for (const { id, repository_id, hash } of results) {
    const address = `/v1/dash/projects/${id}/icon?v=${hash.slice(0, 16)}`;
    found.set(id, address);
    if (repository_id) found.set(repository_id, address);
  }
  return ({ project, repository }) => (project && found.get(project)) || (repository && found.get(repository)) || null;
}

/** PUT /v1/projects/:id/icon `{ data }`: stores the icon of the project, in base64. Null removes it. */
export async function putIcon(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireDevice(ctx);
  const { data } = await readJson(ctx.request, MAX_ICON_BYTES * 2);
  const { id } = await ownedProject(ctx.env, accountId, ctx.params.id);
  if (data === null) {
    await ctx.env.DB.prepare("DELETE FROM project_icons WHERE project_id = ?").bind(id).run();
    return ok();
  }
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(typeof data === "string" ? data : "!"), (c) => c.charCodeAt(0));
  } catch {
    throw new ApiError(400, "bad_request", "data must be base64 or null");
  }
  const type = iconType(bytes);
  if (!type || bytes.length > MAX_ICON_BYTES) throw new ApiError(400, "bad_request", `An icon is a PNG, SVG, WebP or ICO image of at most ${MAX_ICON_BYTES} bytes`);
  await ctx.env.DB.prepare(
    `INSERT INTO project_icons (project_id, hash, type, data, updated_at) SELECT id, ?2, ?3, ?4, ?5 FROM projects WHERE id = ?1 AND deleted_at IS NULL
     ON CONFLICT (project_id) DO UPDATE SET hash = excluded.hash, type = excluded.type, data = excluded.data, updated_at = excluded.updated_at`,
  )
    .bind(id, await sha256Hex(bytes), type, bytes, Date.now())
    .run();
  return ok();
}

/** GET /v1/dash/projects/:id/icon: the image. Its address changes with its content, so the browser keeps it. */
export async function dashIcon(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const row = await ctx.env.DB.prepare(`SELECT i.type, i.data FROM ${VISIBLE} AND p.id = ?2`).bind(accountId, ctx.params.id).first<{ type: string; data: number[] }>();
  if (!row) throw new ApiError(404, "not_found");
  return new Response(new Uint8Array(row.data), {
    headers: {
      "Content-Type": row.type,
      "Cache-Control": "private, max-age=31536000, immutable",
      // A person can open an SVG by its address. It then has no scripts, no network and no origin.
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    },
  });
}

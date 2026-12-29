import { type Ctx, requireSession, shield } from "./auth";
import { ApiError, ok } from "./http";
import type { CodePlatform } from "./platform";
import { ownedProject } from "./projects";
import { refused, type TeamAction, teamAccess } from "./repo-access";
import { liveSpace, names, shareNotes, spaceStub } from "./spaces";
import { HEAD_LENGTH, type NoteHead, type TeamNoteHead } from "./sync-space";
import { ownProject, teamSpace } from "./team-sync";

/** Notes on one page of the list. */
const PAGE = 50;

/** One line of the note list. `at` is a time (ISO), or only a day (YYYY-MM-DD) for a journal entry. */
export interface NoteRow {
  key: string;
  kind: string;
  title: string;
  status: string | null;
  at: string;
}

/** One of the person's own notes. `sharing`: `team` when the team gets it, `earlier` when the team still has the version from a join that is over, `private` when its author marked it so, null for one that only the person has. */
export interface OwnNoteRow extends NoteRow {
  sharing: "team" | "earlier" | "private" | null;
}

function unquote(raw: string): string {
  const value = raw.trim();
  if (value.startsWith('"')) return /^"((?:[^"\\]|\\.)*)/.exec(value)![1].replace(/\\(.)/g, "$1");
  if (value.startsWith("'")) return value.slice(1).split("'")[0];
  return value.split(" #")[0].trim();
}

const isDay = (day: string) => /^\d{4}-\d\d-\d\d$/.test(day) && new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8))).toISOString().startsWith(day);

/** Reads the title, status and time from the first characters of a record. The CLI writes them, but a person can edit the file. */
export function noteRow({ key, kind, head, updated_at }: Pick<NoteHead, "key" | "kind" | "head" | "updated_at">): NoteRow {
  const stored = new Date(updated_at).toISOString();
  if (kind === "hop") {
    const [day, heading = ""] = head.split("\n");
    return { key, kind, title: heading.replace(/^#+\s*/, "").trim() || "Journal entry", status: null, at: isDay(day) ? day : stored };
  }
  const [, start, rest] = /^(\uFEFF?\s*---[ \t]*\r?\n)([\s\S]*)$/.exec(head) ?? [];
  const end = rest?.search(/\r?\n---[ \t]*(?:\r?\n|$)/) ?? -1;
  // Without an end it is frontmatter only when the head stops inside it.
  const front = !start ? "" : end >= 0 ? rest.slice(0, end) : head.length === HEAD_LENGTH ? rest : "";
  // Of a line that is there twice, the CLI reads the last.
  const field = (name: string) => unquote([...front.matchAll(new RegExp(`^${name}:(.*)$`, "gm"))].at(-1)?.[1] ?? "") || null;
  const time = Date.parse(field("timestamp") ?? "");
  return {
    key,
    kind,
    title: field("title") ?? key.slice(key.lastIndexOf("/") + 1).replace(/\.md$/, ""),
    status: field("status"),
    at: Number.isNaN(time) ? stored : new Date(time).toISOString(),
  };
}

function beforeParam(ctx: Ctx): number {
  const raw = ctx.url.searchParams.get("before");
  const before = raw === null ? Number.MAX_SAFE_INTEGER : Number(raw);
  if (!Number.isSafeInteger(before) || before < 1) throw new ApiError(400, "bad_request", "before must be a positive number");
  return before;
}

/** One page of `heads`, which holds one more than fits when there are more. `next` is the `before` of the following page. */
const page = <T extends { seq: number }>(heads: T[]) => ({ heads: heads.slice(0, PAGE), next: heads.length > PAGE ? heads[PAGE - 1].seq : null });

/**
 * GET /v1/dash/projects/:id/notes?before=&older=: the notes of the signed-in person in their own project, the
 * last synced first. `next` is the `before` of the following page, or null at the end. With `older=1` only
 * the ones that the person can still share with the team they joined.
 *
 * @throws ApiError `team_not_joined` for `older` when no join is in force.
 */
export async function dashNotes(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const project = await ownedProject(ctx.env, accountId, ctx.params.id);
  const before = beforeParam(ctx);
  const team = await ctx.env.DB.prepare(
    `SELECT p.repository_id, t.space_generation, m.generation, m.status = 'joined' AS joined
     FROM projects p JOIN team_syncs t ON t.repository_id = p.repository_id AND t.disabled_at IS NULL
       JOIN memberships m ON m.repository_id = p.repository_id AND m.account_id = p.owner_id
     WHERE p.id = ? AND p.owner_type = 'account'`,
  )
    .bind(project.id)
    .first<{ repository_id: string; space_generation: number; generation: number; joined: number }>();
  const join = team?.joined ? team.generation : null;
  const older = ctx.url.searchParams.get("older") === "1";
  if (older && join === null) throw refused("not_joined");
  const { heads, next } = page(await liveSpace(spaceStub(ctx.env, project.id).noteHeads(accountId, before, PAGE + 1, older ? join : null)));
  const earlier = heads.filter((h) => h.shared_from && h.shared_from !== join && !h.marked_private).map((h) => h.team_key);
  // Only the team space knows whether these copies stayed when that join ended.
  const kept = new Set(team && earlier.length > 0 ? await liveSpace(teamSpace(ctx.env, team.repository_id, team.space_generation).liveKeys(accountId, earlier)) : []);
  const sharing = (h: NoteHead) => (h.marked_private ? "private" : join !== null && h.shared_from === join ? "team" : h.shared_from && kept.has(h.team_key) ? "earlier" : null);
  return ok({ notes: heads.map((h): OwnNoteRow => ({ ...noteRow(h), sharing: sharing(h) })), next });
}

async function access(ctx: Ctx, platform: CodePlatform, action: TeamAction) {
  const { accountId } = await requireSession(ctx);
  await shield(ctx.env, `team:${accountId}`);
  const a = await teamAccess(ctx.env, platform, accountId, ctx.params.id, action);
  if (!a.allowed) throw refused(a.reason, a.url);
  return { ...a, accountId };
}

/** GET /v1/dash/repositories/:id/team/notes?before=: the notes that the team shares, the last shared first, each with its author. */
export async function teamNotes(ctx: Ctx, platform: CodePlatform): Promise<Response> {
  const before = beforeParam(ctx);
  const { accountId, spaceGeneration } = await access(ctx, platform, "read");
  const { heads, next } = page<TeamNoteHead>(await teamSpace(ctx.env, ctx.params.id, spaceGeneration).teamHeads(before, PAGE + 1));
  const people = new Map((await names(ctx.env, ctx.params.id, [...new Set(heads.map((h) => h.author_id))])).map((p) => [p.id, p.name]));
  return ok({ notes: heads.map((h) => ({ ...noteRow(h), author: { id: h.author_id, name: people.get(h.author_id) ?? null, me: h.author_id === accountId } })), next });
}

/** POST /v1/dash/repositories/:id/team/share `{ keys }`: shares notes of the person that were there before they joined. */
export async function dashShare(ctx: Ctx, platform: CodePlatform): Promise<Response> {
  const { accountId, generation } = await access(ctx, platform, "share");
  const project = await ownProject(ctx.env, accountId, ctx.params.id);
  if (!project) throw new ApiError(404, "not_found", "You have no synced notes of this repository");
  return ok(await shareNotes(ctx, project, accountId, generation));
}

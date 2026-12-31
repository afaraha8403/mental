import { type Ctx, requireSession, shield, shieldReads } from "./auth";
import { ApiError, ok } from "./http";
import { type NoteRow, noteText } from "./note-text";
import type { CodePlatform } from "./platform";
import { ownedProject } from "./projects";
import { canOpen } from "./repositories";
import { refused, type TeamAction, teamAccess } from "./repo-access";
import { liveSpace, shareNotes, spaceStub } from "./spaces";
import type { ListedNote, NoteFilter } from "./sync-space";
import { ownProject, teamSpace } from "./team-sync";

/** Notes on one page of the list. */
const PAGE = 50;
const MAX_QUERY = 200;
const MAX_WORDS = 8;

/** One of the person's own notes. `sharing`: `team` when the team gets it, `earlier` when the team still has the version from a join that is over, `private` when its author marked it so, null for one that only the person has. */
export interface OwnNoteRow extends NoteRow {
  sharing: "team" | "earlier" | "private" | null;
}

/** Someone on a page of the web app. `avatar`: the address of their profile picture. */
export interface Person {
  id: string;
  name: string | null;
  avatar: string | null;
  me: boolean;
}

/** A row without what only the server needs. */
export const publicRow = ({ key, kind, title, status, at, written_at, tags, topic, excerpt }: NoteRow): NoteRow => ({ key, kind, title, status, at, written_at, tags, topic, excerpt });

/** The people behind `ids`, with the names that teammates see. Someone who deleted their account has none. */
export async function peopleOf(env: Env, platform: CodePlatform, ids: Iterable<string>, viewer: string): Promise<(id: string) => Person> {
  const { results } = await env.DB.prepare(
    `SELECT a.id, COALESCE(k.login, a.display_name) AS name, k.provider_user_id AS user_id FROM accounts a
       LEFT JOIN connections k ON k.account_id = a.id AND k.provider = ?1 AND k.host = ?2
     WHERE a.id IN (SELECT value FROM json_each(?3)) AND a.deleted_at IS NULL`,
  )
    .bind(platform.provider, platform.host, JSON.stringify([...new Set(ids)]))
    .all<{ id: string; name: string | null; user_id: string | null }>();
  const known = new Map(results.map((p) => [p.id, p]));
  return (id) => {
    const p = known.get(id);
    return { id, name: p?.name ?? null, avatar: p?.user_id ? platform.avatarUrl(p.user_id) : null, me: id === viewer };
  };
}

/** Reads `q`, `kind`, `status` and `tag` of a list. */
export function filterOf(ctx: Ctx): NoteFilter {
  const get = (name: string) => ctx.url.searchParams.get(name)?.trim().slice(0, MAX_QUERY) || undefined;
  return {
    kinds: get("kind")?.split(","),
    status: get("status"),
    tag: get("tag"),
    words: get("q")?.toLowerCase().split(/\s+/).slice(0, MAX_WORDS),
  };
}

function beforeOf(ctx: Ctx): string | null {
  const before = ctx.url.searchParams.get("before");
  if (before !== null && !/^\d{1,16}\.\d{1,16}$/.test(before)) throw new ApiError(400, "bad_request", "before must be the next of a page");
  return before;
}

function keyOf(ctx: Ctx): string {
  const key = ctx.url.searchParams.get("key");
  if (!key) throw new ApiError(400, "bad_request", "key is needed");
  return key;
}

const noNote = () => new ApiError(404, "not_found", "This note is not here any more");

/** Who gets the notes of a person's own project. */
export async function sharingOf(env: Env, accountId: string, projectId: string) {
  const team = await env.DB.prepare(
    `SELECT p.repository_id, t.space_generation, m.generation, m.status = 'joined' AS joined
     FROM projects p JOIN team_syncs t ON t.repository_id = p.repository_id AND t.disabled_at IS NULL
       JOIN memberships m ON m.repository_id = p.repository_id AND m.account_id = p.owner_id
     WHERE p.id = ? AND p.owner_type = 'account'`,
  )
    .bind(projectId)
    .first<{ repository_id: string; space_generation: number; generation: number; joined: number }>();
  const join = team?.joined ? team.generation : null;
  return {
    join,
    async rows(notes: ListedNote[]): Promise<OwnNoteRow[]> {
      const earlier = notes.filter((n) => n.shared_from && n.shared_from !== join && !n.marked_private).map((n) => n.team_key);
      // Only the team space knows whether these copies stayed when that join ended.
      const kept = new Set(team && earlier.length > 0 ? await liveSpace(teamSpace(env, team.repository_id, team.space_generation).liveKeys(accountId, earlier)) : []);
      const sharing = (n: ListedNote) => (n.marked_private ? "private" : join !== null && n.shared_from === join ? "team" : n.shared_from && kept.has(n.team_key) ? "earlier" : null);
      return notes.map((n) => ({ ...publicRow(n), sharing: sharing(n) }));
    },
  };
}

/**
 * GET /v1/dash/projects/:id/notes?before=&older=&kind=&status=&tag=&q=: the notes of the signed-in person in their
 * own project, the last written first. `next` is the `before` of the following page, or null at the end. With
 * `older=1` only the ones that the person can still share with the team they joined. `summary` counts
 * what there is to filter by.
 *
 * @throws ApiError `team_not_joined` for `older` when no join is in force.
 */
export async function dashNotes(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  await shieldReads(ctx.env, accountId);
  const project = await ownedProject(ctx.env, accountId, ctx.params.id);
  const before = beforeOf(ctx);
  const { join, rows } = await sharingOf(ctx.env, accountId, project.id);
  const older = ctx.url.searchParams.get("older") === "1";
  if (older && join === null) throw refused("not_joined");
  const { notes, next, summary } = await liveSpace(spaceStub(ctx.env, project.id).notes({ author: accountId, join: older ? join : null, filter: filterOf(ctx), before, limit: PAGE }));
  const { authors: _, ...counts } = summary;
  return ok({ notes: await rows(notes), next, summary: counts });
}

/** GET /v1/dash/projects/:id/note?key=: one of the person's own notes with its text. */
export async function dashNote(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const project = await ownedProject(ctx.env, accountId, ctx.params.id);
  const found = await liveSpace(spaceStub(ctx.env, project.id).noteWithText(accountId, keyOf(ctx)));
  if (!found) throw noNote();
  const [note] = await (await sharingOf(ctx.env, accountId, project.id)).rows([found.note]);
  return ok({ note, ...noteText(note.kind, found.body) });
}

/**
 * GET /v1/dash/projects/:id/note/team?key=: where a teammate reads a note that a link names in its author's own
 * list. Only a note that the team space holds has such a place, so a link gives nobody a note that was not shared.
 *
 * @throws 404 `not_found` also for a person who cannot see the repository, and `team_<reason>` for one who can
 * but may not read its team notes now.
 */
export async function dashSharedNote(ctx: Ctx, platform: CodePlatform): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  await shieldReads(ctx.env, accountId);
  const key = keyOf(ctx);
  const project = await ctx.env.DB.prepare("SELECT owner_id, repository_id FROM projects WHERE id = ? AND owner_type = 'account' AND deleted_at IS NULL")
    .bind(ctx.params.id)
    .first<{ owner_id: string; repository_id: string | null }>();
  // Their own notes open from their own list, so one that is not there has no other place for them.
  if (!project?.repository_id || project.owner_id === accountId || !(await canOpen(ctx.env, accountId, project.repository_id))) throw noNote();
  const a = await teamAccess(ctx.env, platform, accountId, project.repository_id, "read");
  // The repository goes with the answer, so the page can lead to its Team tab.
  if (a.allowed === false && a.reason === "not_joined") {
    throw new ApiError(403, "team_not_joined", "Join the team sync of this repository to read this note", { repository: project.repository_id });
  }
  if (!a.allowed) throw refused(a.reason, a.url);
  // The team copy of a journal entry can have another key, which only the space of its author knows.
  const own = await liveSpace(spaceStub(ctx.env, ctx.params.id!).noteWithText(project.owner_id, key));
  const teamKey = own?.note.team_key ?? key;
  if (!(await teamSpace(ctx.env, project.repository_id, a.spaceGeneration).noteWithText(project.owner_id, teamKey))) throw noNote();
  return ok({ repository: project.repository_id, author: project.owner_id, key: teamKey });
}

async function access(ctx: Ctx, platform: CodePlatform, action: TeamAction) {
  const { accountId } = await requireSession(ctx);
  if (action === "read") await shieldReads(ctx.env, accountId);
  else await shield(ctx.env, `team:${accountId}`);
  const a = await teamAccess(ctx.env, platform, accountId, ctx.params.id, action);
  if (!a.allowed) throw refused(a.reason, a.url);
  return { ...a, accountId };
}

/** GET /v1/dash/repositories/:id/team/note?author=&key=: one note that the team shares, with its text. */
export async function teamNote(ctx: Ctx, platform: CodePlatform): Promise<Response> {
  const key = keyOf(ctx);
  const { accountId, spaceGeneration } = await access(ctx, platform, "read");
  const found = await teamSpace(ctx.env, ctx.params.id, spaceGeneration).noteWithText(ctx.url.searchParams.get("author") ?? "", key);
  if (!found) throw noNote();
  const person = await peopleOf(ctx.env, platform, [found.note.author_id], accountId);
  return ok({ note: { ...publicRow(found.note), author: person(found.note.author_id) }, ...noteText(found.note.kind, found.body) });
}

/** POST /v1/dash/repositories/:id/team/share `{ keys }`: shares notes of the person that were there before they joined. */
export async function dashShare(ctx: Ctx, platform: CodePlatform): Promise<Response> {
  const { accountId, generation } = await access(ctx, platform, "share");
  const project = await ownProject(ctx.env, accountId, ctx.params.id);
  if (!project) throw new ApiError(404, "not_found", "You have no synced notes of this repository");
  return ok(await shareNotes(ctx, project, accountId, generation));
}

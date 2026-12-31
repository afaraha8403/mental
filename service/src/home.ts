import { type Ctx, requireSession, shieldReads } from "./auth";
import { ApiError, ok } from "./http";
import { iconsFor } from "./icons";
import { note } from "./log";
import type { NoteRow } from "./note-text";
import { filterOf, type OwnNoteRow, type Person, peopleOf, publicRow, sharingOf } from "./notes";
import type { CodePlatform } from "./platform";
import { teamAccess } from "./repo-access";
import { liveSpace, spaceStub } from "./spaces";
import type { ListedNote, NoteFilter, NoteList } from "./sync-space";
import { teamSpace } from "./team-sync";

/** Most own projects, and most teams, that one page reads. The newest come first. */
const MAX_SPACES = 40;
const RECENT = 30;
const OPEN = 30;
const PAGE = 50;
const TAGS = 20;
/** What a computer said about the work on it counts for this long, as in the CLI. */
const WORKING_MS = 3 * 24 * 60 * 60 * 1000;
const MAX_FOCUS = 200;

/** Where a note is: a repository of the web app. `id` is the one in the address of its page. */
interface Place {
  id: string;
  name: string;
  /** The profile picture of the owner. */
  avatar: string | null;
  /** The icon that the CLI found in the repository. */
  icon: string | null;
  /** Where the code is, as `host/path`. */
  origin: string | null;
}

/** A note of any repository. `team`: the repository whose team shares it, or null for one of the person's own. */
interface FeedNote extends NoteRow {
  author: Person;
  repository: Place;
  team: string | null;
  /** Who gets it, for one of the person's own notes in {@link dashFeed}. */
  sharing?: OwnNoteRow["sharing"];
}

/** A repository whose team notes the person cannot read now, although they are in its team sync. */
interface Missing {
  id: string;
  name: string;
  reason: string;
}

interface Source {
  place: Place;
  /** The repository on the platform, or null for an own project without one. */
  repository: string | null;
  /** The person's own project, when they sync this repository. */
  project: string | null;
  /** The repository, when the person is in its team sync. */
  team: string | null;
}

/** What someone works on now, as their computer said last. */
export interface Working {
  text: string | null;
  branch: string | null;
  /** The app they work in. */
  via: string | null;
  at: number;
}

/** Everything the person syncs, and every team sync that they are in. */
async function sources(env: Env, platform: CodePlatform, accountId: string): Promise<Source[]> {
  const joined = "EXISTS (SELECT 1 FROM team_syncs t JOIN memberships m ON m.repository_id = t.repository_id AND m.account_id = ?1 AND m.status = 'joined' WHERE t.repository_id = r.id AND t.disabled_at IS NULL AND r.frozen_reason IS NULL)";
  const icon = await iconsFor(env, accountId);
  const [projects, teams] = await env.DB.batch<{ id: string; project: string | null; name: string; origin: string | null; owner_id: string | null; repository_id: string | null; joined: number }>([
    env.DB.prepare(
      `SELECT p.id, p.id AS project, COALESCE(r.full_name, (SELECT substr(MIN(origin_norm), length(?2) + 2) FROM project_origins o WHERE o.project_id = p.id AND origin_norm LIKE ?2 || '/%'), p.name) AS name,
         COALESCE(?2 || '/' || r.full_name, (SELECT MIN(origin_norm) FROM project_origins o WHERE o.project_id = p.id)) AS origin,
         r.owner_id, r.id AS repository_id, r.id IS NOT NULL AND ${joined} AS joined
       FROM projects p LEFT JOIN repositories r ON r.id = p.repository_id
       WHERE p.owner_type = 'account' AND p.owner_id = ?1 AND p.deleted_at IS NULL ORDER BY p.created_at DESC, p.id LIMIT ${MAX_SPACES}`,
    ).bind(accountId, platform.host),
    env.DB.prepare(
      `SELECT r.id, NULL AS project, r.full_name AS name, r.host || '/' || r.full_name AS origin, r.owner_id, r.id AS repository_id, 1 AS joined FROM repositories r
       WHERE ${joined} AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.repository_id = r.id AND p.owner_type = 'account' AND p.owner_id = ?1 AND p.deleted_at IS NULL)
       ORDER BY r.full_name LIMIT ${MAX_SPACES}`,
    ).bind(accountId),
  ]);
  return [...projects.results, ...teams.results].map((r) => ({
    place: { id: r.id, name: r.name, avatar: r.owner_id ? platform.avatarUrl(r.owner_id) : null, icon: icon({ project: r.project, repository: r.repository_id }), origin: r.origin },
    repository: r.repository_id,
    project: r.project,
    team: r.joined ? r.repository_id : null,
  }));
}

/** Answers null instead of an error, so one space that fails does not take the whole page down. */
async function orNull<T>(work: Promise<T>): Promise<T | null> {
  try {
    return await work;
  } catch (error) {
    note({ part_failed: String(error instanceof Error ? error.message : error).slice(0, 200) });
    return null;
  }
}

/** The team space of a source, or `missing` when the person cannot read it now. */
async function openTeam(env: Env, platform: CodePlatform, accountId: string, s: Source): Promise<{ space: ReturnType<typeof teamSpace> | null; missing: Missing[] }> {
  if (!s.team) return { space: null, missing: [] };
  const access = await orNull(teamAccess(env, platform, accountId, s.team, "read"));
  if (access?.allowed) return { space: teamSpace(env, s.team, access.spaceGeneration), missing: [] };
  return { space: null, missing: [{ id: s.place.id, name: s.place.name, reason: access?.reason ?? "unavailable" }] };
}

/** The focus that a computer sent, or null when it says nothing. The text is a person's, so nothing in it is trusted. */
export function workingOf(body: string, updatedAt: number): Working | null {
  if (Date.now() - updatedAt > WORKING_MS) return null;
  try {
    const said = JSON.parse(body) as Record<string, any>;
    const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, MAX_FOCUS) : null);
    return { text: text(said?.focus?.text) ?? text(said?.last) ?? text(said?.head?.subject), branch: text(said?.branch), via: text(said?.via), at: updatedAt };
  } catch {
    return null;
  }
}

/** What the people of a team space work on now: the last word of each person. */
export async function workingIn(space: ReturnType<typeof teamSpace>): Promise<Map<string, Working>> {
  const out = new Map<string, Working>();
  for (const p of await space.presences()) {
    const working = out.has(p.author_id) ? null : workingOf(p.body, p.updated_at);
    if (working) out.set(p.author_id, working);
  }
  return out;
}

const sum = (all: Record<string, number>[]) => {
  const out: Record<string, number> = {};
  for (const counts of all) for (const [name, n] of Object.entries(counts)) out[name] = (out[name] ?? 0) + n;
  return out;
};

type Raw = { note: ListedNote; repository: Place; team: string | null };
const flat = (lists: { list: NoteList | null; place: Place; team: string | null }[]): Raw[] => lists.flatMap(({ list, place, team }) => (list?.notes ?? []).map((n) => ({ note: n, repository: place, team })));
const newestFirst = (rows: Raw[]) => rows.sort((a, b) => b.note.written_at - a.note.written_at);
const feedNote = (r: Raw, person: (id: string) => Person): FeedNote => ({ ...publicRow(r.note), author: person(r.note.author_id), repository: r.repository, team: r.team });

/**
 * GET /v1/dash/home: what happened in everything the person syncs and in every team they are in. `repositories`
 * has the counts and the last note of each, `recent` the last notes, `open` the decisions and attention items that wait, and `working` what
 * teammates work on now. `missing` names the teams that cannot be read now.
 */
export async function dashHome(ctx: Ctx, platform: CodePlatform): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  await shieldReads(ctx.env, accountId);
  const open: NoteFilter = { kinds: ["decision", "attention"], status: "open" };
  const parts = await Promise.all(
    (await sources(ctx.env, platform, accountId)).map(async (s) => {
      const own = s.project ? spaceStub(ctx.env, s.project) : null;
      const { space, missing } = await openTeam(ctx.env, platform, accountId, s);
      const [mine, mineOpen, theirs, theirsOpen, working] = await Promise.all([
        own && orNull(liveSpace(own.notes({ author: accountId, limit: RECENT }))),
        own && orNull(liveSpace(own.notes({ author: accountId, limit: OPEN, filter: open }))),
        // Without an own project here, what the person shared from it before is still with the team.
        space && orNull(space.notes({ except: own ? accountId : undefined, limit: RECENT })),
        space && orNull(space.notes({ except: own ? accountId : undefined, limit: OPEN, filter: open })),
        space && orNull(workingIn(space)),
      ]);
      return { ...s, mine, mineOpen, theirs, theirsOpen, working, missing };
    }),
  );
  const recent = newestFirst(flat(parts.flatMap((p) => [{ list: p.mine, place: p.place, team: null }, { list: p.theirs, place: p.place, team: p.team }]))).slice(0, RECENT);
  const waiting = newestFirst(flat(parts.flatMap((p) => [{ list: p.mineOpen, place: p.place, team: null }, { list: p.theirsOpen, place: p.place, team: p.team }])));
  const authors = parts.flatMap((p) => [...Object.keys(p.theirs?.summary.authors ?? {}), ...(p.working?.keys() ?? [])]);
  const person = await peopleOf(ctx.env, platform, [accountId, ...authors], accountId);
  return ok({
    repositories: parts.map((p) => {
      const lists = [p.mine, p.theirs].filter((l) => l !== null);
      const days = sum(lists.map((l) => l.summary.days));
      const [latest] = newestFirst(flat([{ list: p.mine, place: p.place, team: null }, { list: p.theirs, place: p.place, team: p.team }]));
      return {
        ...p.place,
        total: lists.reduce((sum, l) => sum + l.summary.total, 0),
        open: lists.reduce((sum, l) => sum + (l.summary.statuses.open ?? 0), 0),
        last_at: lists.reduce<number | null>((last, l) => Math.max(last ?? 0, l.summary.last_at ?? 0) || null, null),
        kinds: sum(lists.map((l) => l.summary.kinds)),
        days,
        latest: latest ? feedNote(latest, person) : null,
        people: [...new Set([...Object.keys(p.theirs?.summary.authors ?? {}), ...(p.working?.keys() ?? [])])].map(person),
      };
    }),
    recent: recent.map((r) => feedNote(r, person)),
    open: { total: parts.reduce((sum, p) => sum + (p.mine?.summary.statuses.open ?? 0) + (p.theirs?.summary.statuses.open ?? 0), 0), notes: waiting.slice(0, OPEN).map((r) => feedNote(r, person)) },
    working: parts
      .flatMap((p) => [...(p.working ?? [])].filter(([id]) => id !== accountId).map(([id, w]) => ({ ...w, person: person(id), repository: p.place })))
      .sort((a, b) => b.at - a.at),
    missing: parts.flatMap((p) => p.missing),
  });
}

/**
 * GET /v1/dash/notes?in=&by=&q=&kind=&status=&tag=&before=: the notes of everything that the person syncs and of every
 * team they are in, the last written first. `in`: only this repository, by its id or by that of the own project, `by`: only of this author. `next` is the
 * `before` of the following page, or null at the end. `summary` counts what there is to filter by.
 */
export async function dashFeed(ctx: Ctx, platform: CodePlatform): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const get = (name: string) => ctx.url.searchParams.get(name) || undefined;
  const cursor = get("before");
  if (cursor !== undefined && !/^\d{1,16}\.\d{1,3}\.\d{1,16}$/.test(cursor)) throw new ApiError(400, "bad_request", "before must be the next of a page");
  const [at, rank, seq] = cursor?.split(".") ?? [];
  await shieldReads(ctx.env, accountId);
  const filter: NoteFilter = { ...filterOf(ctx), author: get("by") };
  const place = get("in");
  const from = (await sources(ctx.env, platform, accountId)).filter((s) => !place || s.place.id === place || s.repository === place);
  // Notes of two lists can have the same time. Then the list that comes first goes first, so a page ends in one place.
  const before = (i: number) => (cursor === undefined ? null : `${at}.${i === +rank ? seq : i < +rank ? 0 : Number.MAX_SAFE_INTEGER}`);
  const missing: Missing[] = [];
  const lists = (
    await Promise.all(
      from.map(async (s, i) => {
        const team = await openTeam(ctx.env, platform, accountId, s);
        missing.push(...team.missing);
        const [mine, theirs] = await Promise.all([
          s.project ? orNull(liveSpace(spaceStub(ctx.env, s.project).notes({ author: accountId, limit: PAGE, filter, before: before(2 * i) }))) : null,
          team.space && orNull(team.space.notes({ except: s.project ? accountId : undefined, limit: PAGE, filter, before: before(2 * i + 1) })),
        ]);
        return [
          { list: mine, place: s.place, project: s.project, team: null, rank: 2 * i },
          { list: theirs, place: s.place, project: null, team: s.team, rank: 2 * i + 1 },
        ];
      }),
    )
  ).flat();
  const found = lists.flatMap(({ list, ...source }) => (list?.notes ?? []).map((note) => ({ note, ...source }))).sort((a, b) => b.note.written_at - a.note.written_at || a.rank - b.rank || b.note.seq - a.note.seq);
  const page = found.slice(0, PAGE);
  const last = page.at(-1);
  const summaries = lists.flatMap(({ list }) => (list ? [list.summary] : []));
  const authors = sum(summaries.map((l) => l.authors));
  const [person, sharing] = await Promise.all([
    peopleOf(ctx.env, platform, Object.keys(authors), accountId),
    Promise.all(
      [...new Set(page.flatMap((r) => r.project ?? []))].map(async (project) => {
        const rows = await (await sharingOf(ctx.env, accountId, project)).rows(page.filter((r) => r.project === project).map((r) => r.note));
        return [project, new Map(rows.map((r) => [r.key, r.sharing]))] as const;
      }),
    ).then((all) => new Map(all)),
  ]);
  return ok({
    notes: page.map((r): FeedNote => ({
      ...feedNote({ note: r.note, repository: r.place, team: r.team }, person),
      ...(r.project && { sharing: sharing.get(r.project)?.get(r.note.key) ?? null }),
    })),
    next: last && (found.length > PAGE || lists.some((l) => l.list?.next)) ? `${last.note.written_at}.${last.rank}.${last.note.seq}` : null,
    summary: {
      total: summaries.reduce((n, l) => n + l.total, 0),
      kinds: sum(summaries.map((l) => l.kinds)),
      statuses: sum(summaries.map((l) => l.statuses)),
      tags: Object.entries(sum(summaries.map((l) => Object.fromEntries(l.tags.map((t) => [t.tag, t.count])))))
        .map(([tag, count]) => ({ tag, count }))
        .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
        .slice(0, TAGS),
      people: Object.entries(authors).map(([id, count]) => ({ ...person(id), count })),
    },
    missing,
  });
}

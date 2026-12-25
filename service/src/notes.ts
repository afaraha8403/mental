import { type Ctx, requireSession } from "./auth";
import { ApiError, ok } from "./http";
import { ownedProject } from "./projects";
import { liveSpace, spaceStub } from "./spaces";
import { HEAD_LENGTH, type NoteHead } from "./sync-space";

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

function unquote(raw: string): string {
  const value = raw.trim();
  if (value.startsWith('"')) return /^"((?:[^"\\]|\\.)*)/.exec(value)![1].replace(/\\(.)/g, "$1");
  if (value.startsWith("'")) return value.slice(1).split("'")[0];
  return value.split(" #")[0].trim();
}

const isDay = (day: string) => /^\d{4}-\d\d-\d\d$/.test(day) && new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8))).toISOString().startsWith(day);

/** Reads the title, status and time from the first characters of a record. The CLI writes them, but a person can edit the file. */
export function noteRow({ key, kind, head, updated_at }: NoteHead): NoteRow {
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

/**
 * GET /v1/dash/projects/:id/notes?before=: the notes of the signed-in person in their own project, the
 * last synced first. `next` is the `before` of the following page, or null at the end.
 */
export async function dashNotes(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  const project = await ownedProject(ctx.env, accountId, ctx.params.id);
  const raw = ctx.url.searchParams.get("before");
  const before = raw === null ? Number.MAX_SAFE_INTEGER : Number(raw);
  if (!Number.isSafeInteger(before) || before < 1) throw new ApiError(400, "bad_request", "before must be a positive number");
  const heads = await liveSpace(spaceStub(ctx.env, project.id).noteHeads(accountId, before, PAGE + 1));
  return ok({ notes: heads.slice(0, PAGE).map(noteRow), next: heads.length > PAGE ? heads[PAGE - 1].seq : null });
}

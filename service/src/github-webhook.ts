import type { Ctx } from "./auth";
import { ApiError, ok, readText } from "./http";
import { note } from "./log";

/** GitHub's own limit is 25 MB. A larger body than this only delays a change until the next check of the rights. */
const MAX_BODY = 5 * 1024 * 1024;

type FrozenReason = "new_owner" | "app_removed" | "deleted";

/** Checks `X-Hub-Signature-256` over the exact body. WebCrypto compares in constant time. */
async function signed(secret: string, header: string, body: string): Promise<boolean> {
  const hex = /^sha256=([0-9a-f]{64})$/.exec(header)?.[1];
  if (!hex) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, Uint8Array.from(hex.match(/../g)!, (b) => parseInt(b, 16)), enc.encode(body));
}

const idOf = (value: unknown): string | null => (Number.isSafeInteger((value as { id?: unknown } | null | undefined)?.id) ? String((value as { id: number }).id) : null);

/**
 * POST /v1/webhooks/github: a signed event of the Mental GitHub App.
 *
 * An event only takes away: it voids stored rights, makes lists load again, and stops team sync. What
 * a person may do comes only from a live answer to that person's own token. So an event that is late,
 * repeated or out of order costs one more request to GitHub and never gives a right.
 *
 * @throws ApiError 401 `bad_signature` when the signature is missing or wrong.
 */
export async function githubWebhook(ctx: Ctx): Promise<Response> {
  const secret = ctx.env.GITHUB_WEBHOOK_SECRET;
  if (!secret) throw new ApiError(503, "platform_not_configured", "Webhooks are not configured");
  const signature = ctx.request.headers.get("X-Hub-Signature-256");
  const refused = () => new ApiError(401, "bad_signature", "The signature does not match");
  if (!signature) throw refused();
  const body = await readText(ctx.request, MAX_BODY);
  if (!(await signed(secret, signature, body))) throw refused();

  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    payload = null;
  }
  if (typeof payload !== "object" || payload === null) throw new ApiError(400, "bad_request", "Body must be a JSON object");
  const event = ctx.request.headers.get("X-GitHub-Event") ?? "";
  note({ webhook: `${event}.${(payload as { action?: unknown }).action ?? ""}`.slice(0, 60), delivery: ctx.request.headers.get("X-GitHub-Delivery")?.slice(0, 40) });
  const statements = effects(ctx.env, event, payload, Date.now());
  if (statements.length) await ctx.env.DB.batch(statements);
  return ok();
}

/** The writes one event causes. An unknown event causes none. */
function effects(env: Env, event: string, payload: Record<string, any>, now: number): D1PreparedStatement[] {
  const db = env.DB;
  const action = String(payload.action ?? "");
  const installation = idOf(payload.installation);
  const repository = idOf(payload.repository);
  const sender = idOf(payload.sender);

  // Also refuses a list that was read before now and is saved later.
  const FORGET = "repositories_at = NULL, repositories_void_at = ?2";
  const REPOS_OF = {
    installation: "SELECT id FROM repositories WHERE provider = 'github' AND installation_id = ?1",
    ids: "SELECT id FROM repositories WHERE provider = 'github' AND host = 'github.com' AND provider_repo_id IN (SELECT value FROM json_each(?1))",
  };
  type Scope = { repos: string; key: string };
  /** Makes the people who had a right on these repositories load their list again. */
  const forgetLists = ({ repos, key }: Scope) =>
    db.prepare(`UPDATE connections SET ${FORGET} WHERE provider = 'github' AND account_id IN (SELECT account_id FROM repo_access WHERE repository_id IN (${repos}))`).bind(key, now);
  const forgetSender = () =>
    sender ? [db.prepare(`UPDATE connections SET ${FORGET} WHERE provider = 'github' AND host = 'github.com' AND provider_user_id = ?1`).bind(sender, now)] : [];
  /** Voids every stored right on these repositories. */
  const voidRights = (scope: Scope) => [
    forgetLists(scope),
    db.prepare(`UPDATE repositories SET invalidated_at = ?2 WHERE id IN (${scope.repos})`).bind(scope.key, now),
  ];
  /** Also takes the app away from them, and stops their team sync. A change of owner outranks the other reasons. */
  const detach = (scope: Scope, reason: FrozenReason) => [
    forgetLists(scope),
    db.prepare(
      `UPDATE repositories SET invalidated_at = ?2, installation_id = NULL,
         frozen_reason = CASE WHEN frozen_reason = 'new_owner' OR NOT EXISTS (SELECT 1 FROM team_syncs t WHERE t.repository_id = repositories.id) THEN frozen_reason ELSE ?3 END
       WHERE id IN (${scope.repos})`,
    ).bind(scope.key, now, reason),
  ];
  /** Refuses every list that was read before now and names this installation, also of people Mental has no list of yet. */
  const voidInstallation = () =>
    installation
      ? [
          db.prepare(
            `INSERT INTO installations (provider, installation_id, owner_id, owner_login, void_at, updated_at) VALUES ('github', ?1, ?2, ?3, ?4, ?4)
             ON CONFLICT (provider, installation_id) DO UPDATE SET void_at = excluded.void_at`,
          ).bind(installation, idOf(payload.installation?.account) ?? "", String(payload.installation?.account?.login ?? ""), now),
        ]
      : [];
  const byInstallation: Scope | null = installation ? { repos: REPOS_OF.installation, key: installation } : null;
  const byIds = (ids: (string | null)[]): Scope => ({ repos: REPOS_OF.ids, key: JSON.stringify(ids.filter(Boolean)) });

  if (event === "installation" && byInstallation) {
    if (action === "suspend") {
      return [
        ...voidInstallation(),
        forgetLists(byInstallation),
        db.prepare("UPDATE installations SET suspended_at = ?2, updated_at = ?2 WHERE provider = 'github' AND installation_id = ?1").bind(installation, now),
      ];
    }
    if (action === "deleted") {
      return [...voidInstallation(), ...detach(byInstallation, "app_removed")];
    }
    return [...voidInstallation(), forgetLists(byInstallation), ...forgetSender()];
  }
  if (event === "installation_repositories" && byInstallation) {
    const removed = Array.isArray(payload.repositories_removed) ? payload.repositories_removed.map(idOf) : [];
    return [...voidInstallation(), forgetLists(byInstallation), ...forgetSender(), ...(removed.length ? detach(byIds(removed), "app_removed") : [])];
  }
  if (event === "repository" && repository) {
    const scope = byIds([repository]);
    // A project of that name can belong to a new repository now.
    if (action === "deleted") return [...voidInstallation(), ...detach(scope, "deleted"), db.prepare(`UPDATE projects SET repository_id = NULL WHERE repository_id IN (${scope.repos})`).bind(scope.key)];
    if (action === "transferred") return [...voidInstallation(), ...detach(scope, "new_owner")];
    const archive = action === "archived" ? [db.prepare(`UPDATE repositories SET archived = 1 WHERE id IN (${scope.repos})`).bind(scope.key)] : [];
    return [...voidInstallation(), ...voidRights(scope), ...archive];
  }
  if (event === "github_app_authorization" && action === "revoked" && sender) {
    const mine = "provider = 'github' AND host = 'github.com' AND provider_user_id = ?1";
    return [
      db.prepare(
        `DELETE FROM repo_access WHERE account_id IN (SELECT account_id FROM connections WHERE ${mine})
           AND repository_id IN (SELECT id FROM repositories WHERE provider = 'github')`,
      ).bind(sender),
      db.prepare(
        `UPDATE connections SET access_enc = NULL, access_expires_at = NULL, refresh_enc = NULL, refresh_expires_at = NULL,
           token_version = token_version + 1, refresh_lease_until = NULL, ${FORGET}, updated_at = ?2 WHERE ${mine}`,
      ).bind(sender, now),
    ];
  }
  return [];
}

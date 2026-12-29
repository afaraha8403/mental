import { type Ctx, requireSession, shield } from "./auth";
import { newId } from "./crypto";
import { ApiError, ok, readJson } from "./http";
import { sendMail } from "./mail";
import { appOrigin, renderMailHtml } from "./mail-html";

const MAX_MESSAGE = 500;

/** The account's open Pro access request as `GET /v1/dash/me` and the request route report it. */
export interface AccessRequest {
  created_at: number;
  message: string | null;
}

/** The account's open Pro access request, or null. */
export async function openAccessRequest(env: Env, accountId: string): Promise<AccessRequest | null> {
  return env.DB.prepare("SELECT created_at, message FROM pro_access_requests WHERE account_id = ? AND closed_at IS NULL")
    .bind(accountId)
    .first<AccessRequest>();
}

/**
 * POST /v1/pro/access-request: asks the operator for Pro. One open request per account: a repeat
 * returns the existing one and sends no second mail. Mail goes to `OPERATOR_EMAIL` when it is set, and
 * a mail failure is logged by class only and never fails the request.
 */
export async function requestAccess(ctx: Ctx): Promise<Response> {
  const { accountId } = await requireSession(ctx);
  await shield(ctx.env, `par:${accountId}`);
  const body = await readJson(ctx.request);
  if (body.message !== undefined && body.message !== null && typeof body.message !== "string") {
    throw new ApiError(400, "bad_request", "message must be text");
  }
  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (message.length > MAX_MESSAGE) throw new ApiError(400, "bad_request", `message must be at most ${MAX_MESSAGE} characters`);

  const inserted = await ctx.env.DB.prepare(
    "INSERT INTO pro_access_requests (id, account_id, message, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (account_id) WHERE closed_at IS NULL DO NOTHING",
  )
    .bind(newId("par_"), accountId, message || null, Date.now())
    .run();
  const request = (await openAccessRequest(ctx.env, accountId))!;
  if (inserted.meta.changes === 1) await mailOperator(ctx.env, accountId, request);
  return ok({ request });
}

async function mailOperator(env: Env, accountId: string, request: AccessRequest): Promise<void> {
  if (!env.OPERATOR_EMAIL) return;
  try {
    const row = await env.DB.prepare(
      `SELECT COALESCE((SELECT email_norm FROM account_emails WHERE account_id = ?1 ORDER BY is_primary DESC, verified_at IS NULL, email_norm LIMIT 1),
        (SELECT '@' || login FROM connections WHERE account_id = ?1 AND provider = 'github')) AS who`,
    )
      .bind(accountId)
      .first<{ who: string | null }>();
    const who = row?.who ?? "An account";
    const grant = `node scripts/pro.mjs grant --account ${accountId} --remote`;
    await sendMail(env, {
      to: env.OPERATOR_EMAIL,
      subject: "Mental Pro access request",
      text: `${who} asked for Mental Pro access.\n\n${request.message ? `Message:\n${request.message}\n\n` : ""}Grant it with: ${grant}\n`,
      html: renderMailHtml({
        preheader: `${who} asked for Mental Pro access.`,
        heading: "Pro access request",
        icon: "✉",
        paragraphs: [
          `${who} asked for Mental Pro access.`,
          request.message ? `Message: ${request.message}` : "They sent no message.",
        ],
        facts: [
          { label: "Account", value: who },
          { label: "Grant", value: grant },
        ],
        action: { label: "Open the dashboard", href: `${appOrigin(env)}/` },
      }),
    });
  } catch (error) {
    console.error("access request mail failed", error instanceof Error ? error.name : typeof error);
  }
}

const FROM = { email: "no-reply@getmental.dev", name: "Mental" };

/** An outgoing message. */
export interface Mail {
  to: string;
  subject: string;
  text: string;
  /** Omit for a plain-text message. */
  html?: string;
}

/** A row of the development outbox. */
export interface OutboxRow {
  id: number;
  to: string;
  subject: string;
  text: string;
  html: string;
  created_at: number;
}

/** Returns true when development mode is on. It comes only from `.dev.vars` or tests. */
export function isDevMode(env: Env): boolean {
  return env.DEV_MODE === "1";
}

/**
 * Sends mail through the Email Service binding, or writes it to the
 * `dev_outbox` D1 table in development mode.
 *
 * @throws When the Email Service rejects the message.
 */
export async function sendMail(env: Env, mail: Mail): Promise<void> {
  if (isDevMode(env)) {
    await ensureOutbox(env);
    await env.DB.prepare(
      "INSERT INTO dev_outbox (to_email, subject, text, html, created_at) VALUES (?, ?, ?, ?, ?)",
    )
      .bind(mail.to, mail.subject, mail.text, mail.html ?? "", Date.now())
      .run();
    return;
  }
  await env.EMAIL.send({
    from: FROM,
    to: mail.to,
    subject: mail.subject,
    text: mail.text,
    ...(mail.html === undefined ? {} : { html: mail.html }),
  });
}

/** Returns the newest development outbox messages for one address, newest first. */
export async function readOutbox(env: Env, to: string, limit = 20): Promise<OutboxRow[]> {
  await ensureOutbox(env);
  const { results } = await env.DB.prepare(
    "SELECT id, to_email AS \"to\", subject, text, html, created_at FROM dev_outbox WHERE to_email = ? ORDER BY id DESC LIMIT ?",
  )
    .bind(to, limit)
    .all<OutboxRow>();
  return results;
}

// Created at runtime, never in a migration: production must not have the table.
async function ensureOutbox(env: Env): Promise<void> {
  await env.DB.exec(
    "CREATE TABLE IF NOT EXISTS dev_outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, to_email TEXT NOT NULL, subject TEXT NOT NULL, text TEXT NOT NULL, html TEXT NOT NULL, created_at INTEGER NOT NULL)",
  );
}

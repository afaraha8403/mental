/** Public origin of the marketing site, used for the logo in every HTML mail. */
const SITE = "https://getmental.dev";
/** Brain mark hosted on the marketing site. PNG, because many mail clients drop SVG. */
const LOGO = `${SITE}/logo.png`;

const INK = "#121932";
const MUTED = "#424d68";
const LINE = "#d7ddea";
const WASH = "#eef1f8";
const PAGE = "#f9faf6";
const CARD = "#ffffff";
const ACCENT = "#244bea";
const ON_ACCENT = "#ffffff";
const FONT = "Inter, ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

/** One labelled fact in the details table of an HTML mail. */
export interface MailFact {
  label: string;
  value: string;
}

/** A button and its fallback URL. `href` must be an http or https URL we built. */
export interface MailAction {
  label: string;
  href: string;
}

/** Content of one branded HTML message. Strings are plain text; the renderer escapes them. */
export interface MailLayout {
  /** Inbox preview line. Hidden in the body. */
  preheader: string;
  heading: string;
  /** Short glyph shown beside the heading when images are blocked. */
  icon: string;
  paragraphs: string[];
  facts?: MailFact[];
  action?: MailAction;
  /** Small print under the button, such as link lifetime. */
  note?: string;
}

/**
 * Escapes text for HTML mail. Uses numeric entities so a later reader can
 * match the same encoding the rest of the service already uses.
 */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** Dashboard origin for buttons in security mail. Falls back to production. */
export function appOrigin(env: Env): string {
  const origin = typeof env.APP_ORIGIN === "string" && env.APP_ORIGIN ? env.APP_ORIGIN : "https://app.getmental.dev";
  return origin.replace(/\/$/, "");
}

/** Turns an ISO timestamp into a UTC line a person can scan. Leaves other strings unchanged. */
export function formatMailTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toUTCString().replace(/GMT$/, "UTC");
}

/**
 * Builds a complete HTML document for one Mental mail: logo, heading, facts,
 * a button, and a footer. Table layout and inline CSS keep it readable in
 * clients that strip stylesheets.
 */
export function renderMailHtml(layout: MailLayout): string {
  const facts = (layout.facts ?? []).filter((f) => f.value);
  const action = layout.action && isHttpUrl(layout.action.href) ? layout.action : undefined;
  const paragraphs = layout.paragraphs
    .map(
      (p) =>
        `<p style="margin:0 0 16px;font:400 16px/1.55 ${FONT};color:${INK};">${escapeHtml(p)}</p>`,
    )
    .join("");
  const factRows = facts
    .map(
      (f, i) =>
        `<tr>` +
        `<td style="padding:${i === 0 ? "0" : "10px"} 12px 10px 0;font:600 13px/1.4 ${FONT};color:${MUTED};vertical-align:top;white-space:nowrap;">${escapeHtml(f.label)}</td>` +
        `<td style="padding:${i === 0 ? "0" : "10px"} 0 10px;font:400 14px/1.4 ${FONT};color:${INK};vertical-align:top;">${escapeHtml(f.value)}</td>` +
        `</tr>`,
    )
    .join("");
  const factsBlock = facts.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px;background:${WASH};border-radius:10px;">` +
      `<tr><td style="padding:16px 18px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${factRows}</table></td></tr>` +
      `</table>`
    : "";
  const button = action
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 16px;">` +
      `<tr><td bgcolor="${ACCENT}" style="border-radius:8px;">` +
      `<a href="${escapeHtml(action.href)}" style="display:inline-block;padding:12px 22px;font:600 15px/1.2 ${FONT};color:${ON_ACCENT};text-decoration:none;">${escapeHtml(action.label)}</a>` +
      `</td></tr></table>` +
      `<p style="margin:0 0 16px;font:400 13px/1.5 ${FONT};color:${MUTED};word-break:break-all;">If the button does not work, open this link:<br>` +
      `<a href="${escapeHtml(action.href)}" style="color:${ACCENT};">${escapeHtml(action.href)}</a></p>`
    : "";
  const note = layout.note
    ? `<p style="margin:0;font:400 13px/1.5 ${FONT};color:${MUTED};">${escapeHtml(layout.note)}</p>`
    : "";

  return (
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="color-scheme" content="light">` +
    `<title>${escapeHtml(layout.heading)}</title></head>` +
    `<body style="margin:0;padding:0;background:${PAGE};">` +
    `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${escapeHtml(layout.preheader)}</div>` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${PAGE};">` +
    `<tr><td align="center" style="padding:32px 16px;">` +
    `<table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px;background:${CARD};border:1px solid ${LINE};border-radius:14px;">` +
    `<tr><td style="padding:22px 28px;border-bottom:1px solid ${LINE};">` +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>` +
    `<td style="vertical-align:middle;"><img src="${LOGO}" width="40" height="40" alt="Mental" style="display:block;border:0;outline:none;"></td>` +
    `<td style="padding-left:12px;vertical-align:middle;font:700 18px/1 ${FONT};color:${INK};">Mental</td>` +
    `</tr></table></td></tr>` +
    `<tr><td style="padding:28px;">` +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px;"><tr>` +
    `<td style="width:40px;height:40px;background:${WASH};border-radius:10px;text-align:center;font:20px/40px ${FONT};">${escapeHtml(layout.icon)}</td>` +
    `<td style="padding-left:12px;font:700 22px/1.25 ${FONT};color:${INK};">${escapeHtml(layout.heading)}</td>` +
    `</tr></table>` +
    paragraphs +
    factsBlock +
    button +
    note +
    `</td></tr>` +
    `<tr><td style="padding:18px 28px;background:${WASH};border-top:1px solid ${LINE};border-radius:0 0 14px 14px;">` +
    `<p style="margin:0;font:400 13px/1.5 ${FONT};color:${MUTED};">Mental · <a href="${SITE}" style="color:${ACCENT};text-decoration:none;">getmental.dev</a><br>` +
    `This is an automated message. Do not reply.</p>` +
    `</td></tr></table></td></tr></table></body></html>`
  );
}

function isHttpUrl(href: string): boolean {
  return href.startsWith("https://") || href.startsWith("http://");
}

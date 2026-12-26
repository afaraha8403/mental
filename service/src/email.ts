// Rejects whitespace, control characters and the characters that let one string
// name several recipients or smuggle markup (, ; < > " ' \) into a header or mail.
const EMAIL_PATTERN = /^[^\s@,;<>"'\\\u0000-\u001f\u007f]+@[^\s@,;<>"'\\\u0000-\u001f\u007f]+\.[^\s@,;<>"'\\\u0000-\u001f\u007f]+$/;
const MAX_LOCAL_PART = 64;

/** Lowercases and trims an address. Returns null when it is not a plausible email. */
export function normalizeEmail(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const email = input.trim().toLowerCase();
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) return null;
  return email.indexOf("@") <= MAX_LOCAL_PART ? email : null;
}

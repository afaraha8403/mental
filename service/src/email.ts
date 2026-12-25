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

/**
 * Key for the per-address mail limit: the address without a `+tag` in the
 * local part. Only the limit uses it; the account identity stays the full address.
 */
export function rateKey(email: string): string {
  const at = email.indexOf("@");
  const plus = email.indexOf("+");
  return plus > 0 && plus < at ? email.slice(0, plus) + email.slice(at) : email;
}

const ALPHANUMERIC = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const USER_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";

/** Token prefixes from the API contract. */
export type TokenPrefix = "mtl_dev_" | "mtl_dvc_" | "mtl_lnk_" | "mtl_ses_" | "mtl_inv_" | "mtl_join_" | "mtl_rec_" | "mtl_ghs_";
/** Id prefixes from the API contract. */
export type IdPrefix = "acc_" | "dev_" | "prj_" | "team_" | "inv_" | "jt_" | "aud_" | "clm_" | "ntc_" | "wch_" | "mrg_" | "par_";

/** Returns `length` uniformly random characters from `alphabet` using rejection sampling. */
export function randomString(length: number, alphabet: string): string {
  const limit = 256 - (256 % alphabet.length);
  let out = "";
  while (out.length < length) {
    for (const byte of crypto.getRandomValues(new Uint8Array(length * 2))) {
      if (byte < limit && out.length < length) out += alphabet[byte % alphabet.length];
    }
  }
  return out;
}

/** Creates a secret token: the prefix plus 32 alphanumeric characters. */
export function newToken(prefix: TokenPrefix): string {
  return prefix + randomString(32, ALPHANUMERIC);
}

/** Creates an opaque row id: the prefix plus 20 alphanumeric characters. */
export function newId(prefix: IdPrefix): string {
  return prefix + randomString(20, ALPHANUMERIC);
}

/** Returns true when `value` is a well-formed token with the given prefix. */
export function isToken(value: unknown, prefix: TokenPrefix): value is string {
  return typeof value === "string" && new RegExp(`^${prefix}[A-Za-z0-9]{32}$`).test(value);
}

/** Returns the lowercase hex SHA-256 of the UTF-8 encoding of `text`. */
export async function sha256Hex(text: string | Uint8Array): Promise<string> {
  const bytes = typeof text === "string" ? new TextEncoder().encode(text) : text;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Creates a device user code formatted as `XXXX-XXXX`. */
export function newUserCode(): string {
  const raw = randomString(8, USER_CODE_ALPHABET);
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

/**
 * Normalizes typed user input to `XXXX-XXXX`: case and dash insensitive.
 * Returns null when the input is not a valid user code.
 */
export function normalizeUserCode(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const raw = input.replace(/[-\s]/g, "").toUpperCase();
  if (!new RegExp(`^[${USER_CODE_ALPHABET}]{8}$`).test(raw)) return null;
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

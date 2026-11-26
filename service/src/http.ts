/**
 * Error that a handler throws to produce a contract error envelope. `extra`
 * adds fields to the `error` object, such as `purge: true`.
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string = code,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/** Builds a success envelope response. Never cached, because bodies carry secrets or live state. */
export function ok(fields: Record<string, unknown> = {}, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "no-store");
  return Response.json({ ok: true, ...fields }, { ...init, headers });
}

/** Builds a failure envelope response from an {@link ApiError}. */
export function failure(error: ApiError, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "no-store");
  return Response.json(
    { ok: false, error: { code: error.code, message: error.message, ...error.extra } },
    { ...init, status: error.status, headers },
  );
}

/** Reads a request body as text, refusing anything over `maxBytes` without buffering the excess. */
export async function readText(request: Request, maxBytes: number): Promise<string> {
  const tooBig = () => new ApiError(400, "bad_request", `Body exceeds ${maxBytes} bytes`);
  const declared = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw tooBig();
  if (!request.body) return "";
  // A missing or lying Content-Length must not let a client make the Worker
  // buffer an unbounded body, so count bytes as they arrive and stop early.
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw tooBig();
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/** Reads a JSON object body of at most `maxBytes`. Throws 400 for anything else. */
export async function readJson(
  request: Request,
  maxBytes = 64 * 1024,
): Promise<Record<string, unknown>> {
  const text = await readText(request, maxBytes);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ApiError(400, "bad_request", "Body must be JSON");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ApiError(400, "bad_request", "Body must be a JSON object");
  }
  return value as Record<string, unknown>;
}

/** Returns a trimmed string of 1..`max` characters, or throws 400 naming `field`. */
export function requireString(value: unknown, field: string, max: number): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (text.length < 1 || text.length > max) {
    throw new ApiError(400, "bad_request", `${field} must be 1-${max} characters`);
  }
  return text;
}

/** Returns the client IP from Cloudflare's header, or "unknown" outside Cloudflare. */
export function clientIp(request: Request): string {
  return request.headers.get("CF-Connecting-IP") ?? "unknown";
}

/** Expands an IPv6 address to its eight 16-bit groups, or null when it is not valid IPv6. */
function ipv6Groups(ip: string): number[] | null {
  let text = ip.toLowerCase().split("%")[0];
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (tail) {
    const octets = tail[1].split(".").map(Number);
    if (octets.some((o) => o > 255)) return null;
    text =
      text.slice(0, -tail[1].length) +
      ((octets[0] << 8) | octets[1]).toString(16) +
      ":" +
      ((octets[2] << 8) | octets[3]).toString(16);
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = 8 - head.length - rest.length;
  if (halves.length === 2 ? fill < 1 : fill !== 0) return null;
  const parts = [...head, ...Array<string>(halves.length === 2 ? fill : 0).fill("0"), ...rest];
  const groups = parts.map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  return groups.length === 8 && groups.every((g) => !Number.isNaN(g)) ? groups : null;
}

/**
 * Rate-limit key for the caller: the full IPv4 address, or the /64 prefix for
 * IPv6, because one subscriber usually controls a whole /64 and could
 * otherwise mint unlimited keys. IPv4-mapped IPv6 counts as that IPv4 address.
 */
export function ipKey(request: Request): string {
  const ip = clientIp(request);
  if (!ip.includes(":")) return ip;
  const groups = ipv6Groups(ip);
  if (!groups) return ip;
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return `${groups[6] >> 8}.${groups[6] & 255}.${groups[7] >> 8}.${groups[7] & 255}`;
  }
  return groups.slice(0, 4).map((g) => g.toString(16)).join(":") + "::/64";
}

/**
 * Wider rate-limit key for IPv6 callers: the /48 prefix, which a subscriber
 * usually owns as a whole. Null for IPv4 (and IPv4-mapped IPv6), whose
 * per-address key is already the right size.
 */
export function ipKey48(request: Request): string | null {
  const ip = clientIp(request);
  if (!ip.includes(":")) return null;
  const groups = ipv6Groups(ip);
  if (!groups) return null;
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) return null;
  return groups.slice(0, 3).map((g) => g.toString(16)).join(":") + "::/48";
}

/** Reduces an IP to a coarse prefix (IPv4 /24, IPv6 /64) for storage. */
export function ipPrefix(ip: string): string {
  if (ip.includes(":")) {
    const groups = ipv6Groups(ip);
    return groups ? groups.slice(0, 4).map((g) => g.toString(16)).join(":") + "::/64" : "unknown";
  }
  const parts = ip.split(".");
  return parts.length === 4 ? `${parts.slice(0, 3).join(".")}.0/24` : "unknown";
}

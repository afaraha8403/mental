/** Error that a handler throws to produce a contract error envelope. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string = code,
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
    { ok: false, error: { code: error.code, message: error.message } },
    { ...init, status: error.status, headers },
  );
}

/** Reads a request body as text, refusing anything over `maxBytes`. */
export async function readText(request: Request, maxBytes: number): Promise<string> {
  const declared = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new ApiError(400, "bad_request", `Body exceeds ${maxBytes} bytes`);
  }
  const text = await request.text();
  if (new TextEncoder().encode(text).length > maxBytes) {
    throw new ApiError(400, "bad_request", `Body exceeds ${maxBytes} bytes`);
  }
  return text;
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

/** Reduces an IP to a coarse prefix (IPv4 /24, IPv6 first four groups) for storage. */
export function ipPrefix(ip: string): string {
  if (ip.includes(":")) return ip.split(":").slice(0, 4).join(":") + "::/64";
  const parts = ip.split(".");
  return parts.length === 4 ? `${parts.slice(0, 3).join(".")}.0/24` : "unknown";
}

import { SyncSpace } from "./sync-space";

export { SyncSpace };

/** Sync protocol versions this deployment accepts. */
const SUPPORTED_PROTOCOLS: readonly number[] = [1];

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

function error(status: number, code: string, message?: string): Response {
  return json({ ok: false, error: message ? { code, message } : { code } }, status);
}

/** Returns true when the header is present and names an unsupported version. */
function isUnsupportedProtocol(header: string | null): boolean {
  if (header === null) return false;
  const version = Number(header);
  return !Number.isInteger(version) || !SUPPORTED_PROTOCOLS.includes(version);
}

export default {
  /** Routes `/v1/*` API calls and serves everything else from static assets. */
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname !== "/v1" && !pathname.startsWith("/v1/")) {
      return env.ASSETS.fetch(request);
    }
    if (isUnsupportedProtocol(request.headers.get("X-Mental-Protocol"))) {
      return error(
        426,
        "upgrade_required",
        `Supported protocol versions: ${SUPPORTED_PROTOCOLS.join(", ")}. Update Mental.`,
      );
    }
    if (pathname === "/v1/health" && request.method === "GET") {
      return json({ ok: true, service: "mental-pro", protocol: 1 });
    }
    return error(404, "not_found");
  },
} satisfies ExportedHandler<Env>;

import { AsyncLocalStorage } from "node:async_hooks";
import { randomString } from "./crypto";

/**
 * What one request was about, as ids, codes and counts. It never holds the text or the name of a
 * record, an address, an IP or a full URL: the log is kept outside the database, and deleting an account does not
 * reach it.
 */
export type Facts = Record<string, string | number | boolean | null | undefined>;

const current = new AsyncLocalStorage<Facts>();

/** Adds facts to the log line of the request that runs now. Outside a request it does nothing. */
export function note(facts: Facts): void {
  const line = current.getStore();
  if (line) Object.assign(line, facts);
}

const CLI = /^mental-cli\/[\w.+-]{1,40}$/;

/**
 * Runs a request and writes one log line for it. The answer carries the id of that line in
 * `X-Request-Id`, so a person who reports a failure can name it. A request that no route takes and that is
 * not for the API gets no line: those are scanners.
 */
export async function logged(request: Request, run: () => Promise<Response>): Promise<Response> {
  const facts: Facts = {};
  const started = Date.now();
  const response = await current.run(facts, run);
  const request_id = `req_${randomString(16, "abcdefghijklmnopqrstuvwxyz0123456789")}`;
  response.headers.set("X-Request-Id", request_id);
  if (!facts.route) return response;
  const agent = request.headers.get("User-Agent") ?? "";
  const line = { event: "request", request_id, method: request.method, ...facts, status: response.status, ms: Date.now() - started, client: CLI.test(agent) ? agent : "other" };
  if (response.status >= 500) console.error(line);
  else if (response.status >= 400) console.warn(line);
  else console.log(line);
  return response;
}

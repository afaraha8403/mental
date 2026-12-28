/** Text a command takes from a file or from standard input. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Reads the file named by the first argument, or standard input for `-`.
 * @param {{ rest: string[], cwd?: string }} args
 * @param {{ stdin?: NodeJS.ReadableStream }} io
 * @param {{ maxBytes: number, missing: string }} opts `missing` is the message when no file is named.
 * @returns {Promise<{ text: string, error?: undefined } | { error: string }>}
 */
export async function readInput(args, io, { maxBytes, missing }) {
  const src = args.rest[0] ? String(args.rest[0]) : "";
  if (!src) return { error: missing };
  const tooLarge = { error: `input is larger than ${maxBytes / 1024} KB` };
  try {
    if (src !== "-") {
      const buf = readFileSync(resolve(args.cwd ?? process.cwd(), src));
      return buf.length > maxBytes ? tooLarge : { text: buf.toString("utf8") };
    }
    const chunks = [];
    let size = 0;
    for await (const c of io.stdin ?? process.stdin) {
      const chunk = Buffer.from(c);
      size += chunk.length;
      if (size > maxBytes) return tooLarge;
      chunks.push(chunk);
    }
    return { text: Buffer.concat(chunks).toString("utf8") };
  } catch (err) {
    return { error: `cannot read ${src}: ${err instanceof Error ? err.message : String(err)}` };
  }
}

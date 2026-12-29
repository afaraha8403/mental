/**
 * The picture of a repository in the Mental Pro app: an icon, favicon or logo that git tracks in it.
 * Mental asks GitHub for no code, so the picture comes from the working copy.
 */
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { runGit } from "./git.mjs";

/** Largest icon, in bytes. The server has the same number (service/src/icons.ts). */
const MAX_ICON_BYTES = 128 * 1024;
/** Most candidates that are opened. */
const MAX_TRIES = 20;
/** A wide logo is not readable as a small square. */
const MAX_RATIO = 1.35;
const MIN_PNG_SIDE = 32;

/** The best first: at the same depth, an earlier name goes before a later one, and then an earlier type. */
const NAMES = [/^(app-?|repo-?)?icon$/, /^(logo-?(mark|icon)|brand-?mark)$/, /^logo$/, /^favicon$/, /^apple-(touch-)?icon$/, /^(icon|favicon|logo|android-chrome)-?\d+(x\d+)?$/, /^ic_launcher$/];
const TYPES = ["svg", "png", "webp", "ico"];
const SKIP = /(^|\/)(\.[^/]+|node_modules|vendor|third[_-]party|tests?|__tests__|fixtures?|examples?|samples?|templates?|e2e|dist|build)\//i;

/** Width and height of an image, or null when the file does not say. */
function sizeOf(bytes, type) {
  if (type === "png") return bytes.length > 24 ? [bytes.readUInt32BE(16), bytes.readUInt32BE(20)] : [0, 0];
  if (type !== "svg") return null;
  const root = /<svg[\s>][^>]*/i.exec(bytes.toString("utf8", 0, 4096))?.[0];
  if (!root) return [0, 0];
  const box = /\sviewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(root);
  const side = (name) => new RegExp(`\\s${name}\\s*=\\s*["']([\\d.]+)(px)?["']`, "i").exec(root)?.[1];
  const [w, h] = box ? [box[1], box[2]] : [side("width"), side("height")];
  return w && h ? [Number(w), Number(h)] : null;
}

const MAGIC = { png: "89504e470d0a1a0a", webp: "52494646", ico: "00000100" };

/** Whether the bytes are an image of this type that is readable as a small square. */
function usable(bytes, type) {
  if (MAGIC[type] && !bytes.subarray(0, 8).toString("hex").startsWith(MAGIC[type])) return false;
  const size = sizeOf(bytes, type);
  if (!size) return true;
  const [w, h] = size;
  return w > 0 && h > 0 && Math.max(w / h, h / w) <= MAX_RATIO && (type !== "png" || w >= MIN_PNG_SIDE);
}

/**
 * Finds the icon of a repository: the one nearest to its root that is small and about square.
 * @param {string} gitRoot
 * @param {NodeJS.ProcessEnv} env
 * @returns {{ path: string, data: Buffer, hash: string } | null}
 */
export function findRepoIcon(gitRoot, env) {
  const listed = runGit(gitRoot, ["ls-files", "-z", "--", ...["icon", "logo", "mark", "android-chrome", "ic_launcher"].flatMap((n) => TYPES.map((t) => `:(icase)*${n}*.${t}`))], { env });
  if (listed.status !== 0) return null;
  const found = [];
  for (const path of listed.stdout.split("\0")) {
    const [, name, type] = /^(.+)\.([a-z]+)$/.exec(basename(path).toLowerCase()) ?? [];
    const rank = name ? NAMES.findIndex((n) => n.test(name)) : -1;
    if (rank < 0 || SKIP.test(path)) continue;
    found.push({ path, type, order: [path.split("/").length, rank, TYPES.indexOf(type)] });
  }
  found.sort((a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1] || a.order[2] - b.order[2] || (a.path < b.path ? -1 : 1));
  for (const { path, type } of found.slice(0, MAX_TRIES)) {
    try {
      const file = join(gitRoot, path);
      const stat = lstatSync(file);
      // A link can point out of the repository.
      if (!stat.isFile() || stat.size === 0 || stat.size > MAX_ICON_BYTES) continue;
      const data = readFileSync(file);
      if (usable(data, type)) return { path, data, hash: createHash("sha256").update(data).digest("hex") };
    } catch {
      // Tracked by git, and not in the working copy.
    }
  }
  return null;
}

/**
 * Sends the icon of the repository when it is not the one that was sent last. It is decoration, so a failure
 * is left to the next sync.
 * @param {{ gitRoot: string, env: NodeJS.ProcessEnv, client: { putIcon: (id: string, data: string | null) => Promise<unknown> }, serverProjectId: string, sent: string | null }} opts `sent`: the hash that was sent last.
 * @returns {Promise<{ sent: string | null, path: string | null }>} `path` names the file when it was sent now.
 */
export async function syncIcon({ gitRoot, env, client, serverProjectId, sent }) {
  const icon = findRepoIcon(gitRoot, env);
  if ((icon?.hash ?? null) === sent) return { sent, path: null };
  try {
    await client.putIcon(serverProjectId, icon ? icon.data.toString("base64") : null);
    return { sent: icon?.hash ?? null, path: icon?.path ?? null };
  } catch {
    return { sent, path: null };
  }
}

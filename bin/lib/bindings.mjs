/**
 * UUID bindings: identity survives path change. Origin is a hint, not the id.
 */
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { retryTransient, writeAtomic, withFileLock } from "./atomic.mjs";
import { normalizeOrigin } from "./git.mjs";

export const BINDINGS_VERSION = 1;

/**
 * @param {string} home
 */
export function userMentalDir(home) {
  return join(home, ".mental");
}

/**
 * @param {string} home
 */
export function bindingsPath(home) {
  return join(userMentalDir(home), "bindings.json");
}

/**
 * @param {string} home
 * @param {string} id
 */
export function projectSliceDir(home, id) {
  return join(userMentalDir(home), "projects", id);
}

/**
 * Packed slice ids are UUIDs so they cannot be used as path-escape segments.
 * @param {unknown} id
 * @returns {boolean}
 */
export function isPortableSliceId(id) {
  return typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
}

/**
 * @param {string} home
 * @returns {{ version: number, bindings: Array<{
 *   id: string,
 *   name: string,
 *   origins: string[],
 *   paths: string[],
 *   updatedAt: string,
 *   serverProjectId?: string,
 *   proProfile?: string,
 *   restoredAt?: string,
 * }> }}
 */
export function loadBindings(home) {
  const file = bindingsPath(home);
  let text;
  try {
    text = retryTransient(() => readFileSync(file, "utf8"));
  } catch (err) {
    // Only a missing file means "no bindings". Reading any other failure that way would send
    // a read to the wrong bundle and let a write mint a second identity for a known project.
    if (/** @type {any} */ (err)?.code === "ENOENT") return { version: BINDINGS_VERSION, bindings: [] };
    throw err;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`Corrupt bindings file: ${file}`);
  }
  if (!parsed || parsed.version !== BINDINGS_VERSION || !Array.isArray(parsed.bindings)) {
    throw new Error(`Unsupported bindings.json in ${file}`);
  }
  return parsed;
}

/**
 * @param {string} home
 * @param {{ version: number, bindings: object[] }} data
 */
function bindingsLock(home) {
  return join(userMentalDir(home), "bindings.lock");
}

export function saveBindings(home, data) {
  const file = bindingsPath(home);
  mkdirSync(dirname(file), { recursive: true });
  withFileLock(bindingsLock(home), () => {
    writeAtomic(file, `${JSON.stringify(data, null, 2)}\n`);
  });
}

/**
 * Insert a packed identity with empty paths so this machine's clones keep matching by path.
 * @param {string} home
 * @param {{ id: string, name?: string, origins?: string[] }} identity
 * @param {{ now?: string }} [opts]
 */
export function adoptPortableIdentity(home, identity, opts) {
  return withFileLock(bindingsLock(home), () => adoptPortableIdentityInner(home, identity, opts));
}
function adoptPortableIdentityInner(home, identity, { now = nowIso() } = {}) {
  if (!isPortableSliceId(identity?.id)) {
    return { created: false, binding: null };
  }
  const data = loadBindings(home);
  const existing = data.bindings.find((b) => b.id === identity.id);
  if (existing) return { created: false, binding: existing };
  const binding = {
    id: identity.id,
    name: identity.name || identity.id,
    origins: Array.isArray(identity.origins) ? [...identity.origins] : [],
    paths: [],
    updatedAt: now,
  };
  data.bindings.push(binding);
  saveBindings(home, data);
  return { created: true, binding };
}

/**
 * Record that leftover `./.mental` was copied into this project's home slice.
 * @param {string} home
 * @param {string} id
 * @param {string} from
 * @param {{ copied?: string[], now?: string }} [opts]
 */
export function recordLegacyImport(home, id, from, opts) {
  return withFileLock(bindingsLock(home), () => recordLegacyImportInner(home, id, from, opts));
}
function recordLegacyImportInner(home, id, from, { copied = [], now = nowIso() } = {}) {
  const data = loadBindings(home);
  const binding = data.bindings.find((b) => b.id === id);
  if (!binding) return false;
  const abs = resolve(from);
  let changed = false;
  if (binding.legacyImportedFrom !== abs) {
    binding.legacyImportedFrom = abs;
    changed = true;
  }
  if (copied.length > 0 || !binding.legacyImportedAt) {
    binding.legacyImportedAt = now;
    changed = true;
  }
  if (changed) {
    binding.updatedAt = now;
    saveBindings(home, data);
  }
  return changed;
}

/**
 * @param {string} home
 * @param {string} id
 * @param {"home" | "local"} store
 */
export function setBindingStore(home, id, store) {
  return withFileLock(bindingsLock(home), () => setBindingStoreInner(home, id, store));
}
function setBindingStoreInner(home, id, store) {
  const data = loadBindings(home);
  const binding = data.bindings.find((b) => b.id === id);
  if (!binding) return false;
  if (binding.store === store) return false;
  binding.store = store;
  binding.updatedAt = nowIso();
  saveBindings(home, data);
  return true;
}

/**
 * Remember which Mental Pro server project a local binding syncs to (`serverProjectId`).
 * The field is optional; bindings files without it keep loading unchanged.
 * @param {string} home
 * @param {string} id
 * @param {string | null} serverProjectId
 * @returns {boolean} Whether the file changed.
 */
export function setBindingServerProject(home, id, serverProjectId) {
  return withFileLock(bindingsLock(home), () => {
    const data = loadBindings(home);
    const binding = data.bindings.find((b) => b.id === id);
    if (!binding) return false;
    if ((binding.serverProjectId ?? null) === serverProjectId) return false;
    if (serverProjectId === null) delete binding.serverProjectId;
    else binding.serverProjectId = serverProjectId;
    saveBindings(home, data);
    return true;
  });
}

/**
 * Stamps the moment `mental restore` wrote files into a binding. The next Pro sync of that project
 * runs in reconcile mode until it completes (Appendix F4). `id` null stamps the personal bundle.
 * @param {string} home @param {string | null} id Local binding id.
 * @param {string} [at] ISO time; defaults to now.
 * @returns {boolean} Whether a stamp was stored.
 */
export function markBindingRestored(home, id, at = new Date().toISOString()) {
  return withFileLock(bindingsLock(home), () => {
    const data = loadBindings(home);
    if (id === null) {
      data.personal = { ...(data.personal ?? {}), restoredAt: at };
    } else {
      const binding = data.bindings.find((b) => b.id === id);
      if (!binding) return false;
      binding.restoredAt = at;
    }
    saveBindings(home, data);
    return true;
  });
}

/**
 * When `mental restore` last wrote the personal bundle, or null.
 * @param {string} home
 * @returns {string | null}
 */
export function getPersonalRestoredAt(home) {
  const at = loadBindings(home).personal?.restoredAt;
  return typeof at === "string" && at ? at : null;
}

/**
 * The Pro project that the non-git personal bundle (`~/.mental`) syncs to, or null.
 * It lives at the top level of `bindings.json` because the personal bundle has no binding.
 * @param {string} home
 * @returns {string | null}
 */
export function getPersonalServerProject(home) {
  const id = loadBindings(home).personal?.serverProjectId;
  return typeof id === "string" && id ? id : null;
}

/**
 * Remember (or with null, forget) the Pro project of the personal bundle.
 * @param {string} home
 * @param {string | null} serverProjectId
 * @returns {boolean} Whether the file changed.
 */
export function setPersonalServerProject(home, serverProjectId) {
  return withFileLock(bindingsLock(home), () => {
    const data = loadBindings(home);
    if (getPersonalServerProject(home) === serverProjectId) return false;
    const keep = {};
    for (const k of ["restoredAt", "proProfile"]) if (data.personal?.[k]) keep[k] = data.personal[k];
    if (serverProjectId === null) {
      if (Object.keys(keep).length) data.personal = keep;
      else delete data.personal;
    } else data.personal = { serverProjectId, ...keep };
    saveBindings(home, data);
    return true;
  });
}

/**
 * The Pro identity profile a local binding is pinned to, or null when it is not pinned yet.
 * @param {string} home @param {string | null} id Local binding id; null is the personal bundle.
 * @returns {string | null}
 */
export function getBindingProProfile(home, id) {
  const data = loadBindings(home);
  const p = id === null ? data.personal?.proProfile : data.bindings.find((b) => b.id === id)?.proProfile;
  return typeof p === "string" && p ? p : null;
}

/**
 * Pins a binding (or, with a null id, the personal bundle) to a Pro identity profile.
 * @param {string} home @param {string | null} id @param {string} profile
 * @returns {boolean} Whether the file changed.
 */
export function setBindingProProfile(home, id, profile) {
  return withFileLock(bindingsLock(home), () => {
    const data = loadBindings(home);
    const holder = id === null ? (data.personal ??= {}) : data.bindings.find((b) => b.id === id);
    if (!holder || holder.proProfile === profile) return false;
    holder.proProfile = profile;
    saveBindings(home, data);
    return true;
  });
}

/**
 * Points every pin at `from` to `to` after a profile rename.
 * @param {string} home @param {string} from @param {string} to
 * @returns {number} How many pins changed.
 */
export function renameBindingProProfile(home, from, to) {
  return withFileLock(bindingsLock(home), () => {
    const data = loadBindings(home);
    const holders = [...data.bindings, ...(data.personal ? [data.personal] : [])].filter((h) => h.proProfile === from);
    for (const h of holders) h.proProfile = to;
    if (holders.length) saveBindings(home, data);
    return holders.length;
  });
}

/**
 * How many bindings (and the personal bundle) are pinned to each profile name.
 * @param {string} home
 * @returns {Map<string, number>}
 */
export function countBindingProProfiles(home) {
  const data = loadBindings(home);
  const counts = new Map();
  for (const h of [...data.bindings, ...(data.personal ? [data.personal] : [])]) {
    if (h.proProfile) counts.set(h.proProfile, (counts.get(h.proProfile) ?? 0) + 1);
  }
  return counts;
}

/**
 * Read optional `.mental-id` (uuid only) from a directory.
 * @param {string} dir
 * @returns {string | null}
 */
export function readMentalId(dir) {
  try {
    return readFileSync(join(dir, ".mental-id"), "utf8").trim() || null;
  } catch {
    return null;
  }
}

const storeMarker = (dir) => join(dir, ".mental", ".mental-local");

/**
 * The project id that the `./.mental` store in a folder carries. The folder can move, and another project
 * can take its place, so this says more than the folder name.
 * @param {string} dir
 * @returns {string | null} null without a store, and for a store that Mental 0.17.2 or older made
 */
export function readStoreId(dir) {
  try {
    const id = readFileSync(storeMarker(dir), "utf8").trim();
    return isPortableSliceId(id) ? id : null;
  } catch {
    return null;
  }
}

/**
 * Writes the project id into the `./.mental` store of a folder, if it has one.
 * @param {string} dir
 * @param {string} id
 * @returns {boolean} false when the store cannot be written now. It gets its id with a later write.
 */
function stampStore(dir, id) {
  try {
    if (readFileSync(storeMarker(dir), "utf8").trim() === id) return true;
  } catch (err) {
    // A store that cannot be opened is there all the same.
    if (["ENOENT", "ENOTDIR"].includes(/** @type {any} */ (err)?.code)) return true;
  }
  try {
    writeAtomic(storeMarker(dir), `${id}\n`);
    return true;
  } catch {
    return false;
  }
}

/** @param {string} dir */
const readOnly = (dir) => ({ ok: /** @type {const} */ (false), code: "store-read-only", message: `Nothing changed, because Mental cannot write ${storeMarker(dir)}.` });

/**
 * The store that is in a folder now, to compare with the one that a project remembers there.
 * @param {string} dir
 * @returns {{ id: string | null, ino: number } | null}
 */
function storeIn(dir) {
  try {
    return existsSync(storeMarker(dir)) ? { id: readStoreId(dir), ino: statSync(dirname(storeMarker(dir))).ino } : null;
  } catch {
    return null;
  }
}

/**
 * Saves that a clone is now of the project `id`. With a local store, the old project lets go of the folder last,
 * so a stop at any moment leaves the store with a project that knows it.
 * @returns {{ ok: true } | { ok: false, code: string, message: string }}
 */
function handOver(home, next, abs, id, now) {
  const before = loadBindings(home);
  const store = storeIn(abs);
  if (!store) reclaimPath(home, next, id, abs, now, null, { forget: false });
  saveBindings(home, next);
  // `.mental-id` counts more than the store, so it goes first: after a stop, the next command here finishes the move.
  // It must not be committed (doctor ignore).
  const pin = join(abs, ".mental-id");
  const pinned = readMentalId(abs);
  writeAtomic(pin, `${id}\n`);
  if (!stampStore(abs, id)) {
    if (pinned) writeAtomic(pin, `${pinned}\n`);
    else unlinkSync(pin);
    saveBindings(home, before);
    return readOnly(abs);
  }
  const data = loadBindings(home);
  if (reclaimPath(home, data, id, abs, now, store, { forget: false })) saveBindings(home, data);
  return { ok: true };
}

function nowIso() {
  return new Date().toISOString();
}

function matchesPath(binding, absPath) {
  const want = resolve(absPath);
  return (binding.paths || []).some((p) => resolve(p) === want);
}

/**
 * Resolve (and possibly create) a UUID binding for a git worktree.
 *
 * @param {{
 *   gitRoot: string,
 *   origin?: string | null,
 *   upstream?: string | null,
 *   home: string,
 *   write?: boolean,
 *   now?: string,
 *   newId?: () => string,
 * }} opts
 * @returns {{
 *   ok: true,
 *   id: string,
 *   created: boolean,
 *   reason: string,
 *   binding: object,
 * } | {
 *   ok: false,
 *   code: string,
 *   message: string,
 *   fromId?: string,
 * }}
 */
export function resolveOrCreateBinding(opts) {
  // `bindings.json` is replaced atomically, so a read needs no lock. A write takes it only when
  // there is something to store, and then decides again from the file as it is under the lock.
  const seen = resolveOrCreateBindingInner({ ...opts, write: false });
  if (opts.write === false) return withoutPending(seen);
  const found = seen.ok && seen.id && !seen.pending ? seen : withFileLock(bindingsLock(opts.home), () => resolveOrCreateBindingInner(opts));
  if (found.ok && found.id) stampStore(resolve(opts.gitRoot), found.id);
  return withoutPending(found);
}

/** `pending` is internal: a match whose path or origin is not stored yet. */
function withoutPending({ pending, ...result }) {
  return result;
}

function resolveOrCreateBindingInner({
  gitRoot,
  origin = null,
  upstream = null,
  home,
  write = true,
  now = nowIso(),
  newId = () => randomUUID(),
}) {
  const data = loadBindings(home);
  const bindings = data.bindings;
  const absRoot = resolve(gitRoot);
  const originN = normalizeOrigin(origin);
  const upstreamN = normalizeOrigin(upstream);
  const mentalId = readMentalId(absRoot);
  const storeId = readStoreId(absRoot);

  const byId = (id) => bindings.find((b) => b.id === id);

  if (mentalId) {
    const hit = byId(mentalId);
    if (hit) {
      const changed = appendHints(hit, { origin: originN, path: absRoot, now });
      if (write && changed) saveBindings(home, data);
      return { ok: true, id: hit.id, created: false, reason: "matched .mental-id", binding: hit, pending: changed };
    }
    // Stale .mental-id that matches nothing: fall through rather than inventing
    // a binding for a dead uuid (user can remap). Continue other heuristics.
  }

  const stamped = storeId ? byId(storeId) : undefined;
  // A folder with the id of a known project is that project, unless it is a copy and the original is still there.
  const original = (p) => {
    const store = storeIn(p);
    return store !== null && (store.id ?? storeId) === storeId;
  };
  const own = stamped && (matchesPath(stamped, absRoot) || !(stamped.paths || []).some(original)) ? stamped : undefined;
  const hits = originN ? bindings.filter((b) => (b.origins || []).includes(originN)) : [];
  // A store of a project with another git remote stays with it. Its records must not mix with those of the project that has this remote.
  const other = own?.origins?.length && hits.length && !hits.includes(own) ? hits[0] : undefined;

  if (originN && !other) {
    const same = hits.filter((b) => b.id === storeId);
    const here = same.length ? same : hits.filter((b) => matchesPath(b, absRoot));
    if (hits.length > 1 && here.length !== 1) {
      return {
        ok: false,
        code: "ambiguous-origin",
        message: `Multiple bindings share origin ${originN}. Run mental remap --to <id>.`,
      };
    }
    if (here.length === 1 || hits.length === 1) {
      const hit = here[0] || hits[0];
      const store = storeIn(absRoot);
      const changed = appendHints(hit, { origin: originN, path: absRoot, now });
      // The store says who it belongs to before the old project forgets it.
      const reclaimed = (!write || stampStore(absRoot, hit.id)) && reclaimPath(home, data, hit.id, absRoot, now, store);
      if (write && (changed || reclaimed)) saveBindings(home, data);
      return {
        ok: true,
        id: hit.id,
        created: false,
        reason: here.length === 1 ? `matched origin ${originN} at path` : `matched origin ${originN}`,
        binding: hit,
        pending: changed || reclaimed,
      };
    }
  }

  if (own) {
    const changed = appendHints(own, { origin: other ? null : originN, path: absRoot, now });
    if (write && changed) saveBindings(home, data);
    const reason = `matched the id in ./.mental${other ? `; its git remote is the one of ${other.name}, so run mental remap --to ${other.id} if this is the same project` : ""}`;
    return { ok: true, id: own.id, created: false, reason, binding: own, pending: changed };
  }

  // A store that names another project outweighs a folder name that Mental remembers.
  const pathHits = storeId ? [] : bindings.filter((b) => matchesPath(b, absRoot));
  if (pathHits.length > 1) {
    return {
      ok: false,
      code: "ambiguous-path",
      message: `Multiple bindings share path ${absRoot}. Run mental remap.`,
    };
  }
  if (pathHits.length === 1) {
    const hit = pathHits[0];
    const changed = appendHints(hit, { origin: originN, path: absRoot, now });
    if (write && changed) saveBindings(home, data);
    return {
      ok: true,
      id: hit.id,
      created: false,
      reason: "matched path",
      binding: hit,
      pending: changed,
    };
  }

  // Fork heuristic: new origin, but upstream matches an existing origin.
  if (originN && upstreamN && originN !== upstreamN) {
    const upHits = bindings.filter((b) => (b.origins || []).includes(upstreamN));
    if (upHits.length === 1) {
      return {
        ok: false,
        code: "fork",
        message: `Origin ${originN} looks like a fork of ${upHits[0].name} (${upHits[0].id}). Run mental remap --from ${upHits[0].id} or mental split.`,
        fromId: upHits[0].id,
      };
    }
  }

  if (!write) {
    return {
      ok: true,
      id: null,
      created: false,
      reason: "no binding yet (read-only)",
      binding: null,
    };
  }

  const store = storeIn(absRoot);
  const id = storeId && !byId(storeId) ? storeId : newId();
  // Without its own id in the store, a copy would become a new project with every command.
  if (storeId && !stampStore(absRoot, id)) return readOnly(absRoot);
  const name = absRoot.split(/[/\\]/).filter(Boolean).pop() || id;
  const binding = {
    id,
    name,
    origins: originN ? [originN] : [],
    paths: [absRoot],
    updatedAt: now,
  };
  noteStore(binding, absRoot);
  bindings.push(binding);
  if (storeId) reclaimPath(home, data, id, absRoot, now, store);
  saveBindings(home, data);
  // Do not write `.mental-id` here: `where` must not drop files into a
  // worktree that may be public. Identity lives in bindings.json; remap
  // (phase 5) may write the optional hint after ignore is in place.
  return {
    ok: true,
    id,
    created: true,
    reason: originN ? `new binding for ${originN}` : "new binding for path",
    binding,
  };
}

/**
 * When origin later matches an existing binding, drop this path from other
 * bindings (git-init-by-path orphan) so identity merges instead of forking.
 * @param {ReturnType<typeof storeIn>} store the store in the folder, as it was before it got the id of `keepId`
 * @param {{ forget?: boolean }} [opts] forget: drop a project that nothing leads to any more
 * @returns {boolean} whether anything changed
 */
function reclaimPath(home, data, keepId, absPath, now, store, { forget = true } = {}) {
  const want = resolve(absPath);
  let changed = false;
  data.bindings = data.bindings.filter((b) => {
    if (b.id === keepId || !dropPath(b, want, store)) return true;
    b.updatedAt = now;
    changed = true;
    // Without a path and an origin nothing finds the project again, but its records can still be there.
    return !forget || b.paths.length > 0 || (b.origins || []).length > 0 || (b.stores || []).length > 0 || existsSync(join(projectSliceDir(home, b.id), "index.md"));
  });
  return changed;
}

/**
 * Forgets a clone folder of a binding, and its local store when `store`, the one that is there now, is the same one.
 * A store that is away stays noted. A backup then keeps its records from the last time.
 * @param {any} binding
 * @param {string} abs
 * @param {ReturnType<typeof storeIn>} store
 * @returns {boolean} whether the folder was there
 */
function dropPath(binding, abs, store) {
  const keep = (p) => resolve(p) !== abs;
  const known = (binding.paths || []).some((p) => !keep(p));
  if (known) binding.paths = binding.paths.filter(keep);
  const gone = (s) => store !== null && (store.id ? store.id === binding.id : store.ino === s.ino);
  if (binding.stores) binding.stores = binding.stores.filter((s) => keep(s.path) || !gone(s));
  return known;
}

/**
 * Remembers where a project has a local store, so a backup can say when one is missing. A renamed folder keeps
 * its inode number, and a copy gets a new one.
 * @returns {boolean} whether the binding mutated
 */
function noteStore(binding, abs) {
  let ino;
  try {
    ino = statSync(dirname(storeMarker(abs))).ino;
  } catch {
    return false;
  }
  if (!existsSync(storeMarker(abs)) || (binding.stores || []).some((s) => s.path === abs && s.ino === ino)) return false;
  for (const old of (binding.stores || []).filter((s) => s.ino === ino && !existsSync(s.path))) dropPath(binding, resolve(old.path), { id: null, ino });
  binding.stores = [...(binding.stores || []).filter((s) => s.path !== abs), { path: abs, ino }];
  return true;
}

/**
 * @returns {boolean} whether the binding mutated
 */
function appendHints(binding, { origin, path, now }) {
  let changed = false;
  if (origin && !(binding.origins || []).includes(origin)) {
    binding.origins = [...(binding.origins || []), origin];
    changed = true;
  }
  if (path) {
    const abs = resolve(path);
    const has = (binding.paths || []).some((p) => resolve(p) === abs);
    if (!has) {
      binding.paths = [...(binding.paths || []), abs];
      changed = true;
    }
    if (noteStore(binding, abs)) changed = true;
  }
  if (changed) binding.updatedAt = now;
  return changed;
}

/**
 * Point this git root at an existing UUID. Writes `.mental-id`.
 * @param {{ home: string, gitRoot: string, toId: string, origin?: string | null }} opts
 */
export function remapToBinding(opts) {
  return withFileLock(bindingsLock(opts.home), () => remapToBindingInner(opts));
}
function remapToBindingInner({ home, gitRoot, toId, origin = null, now = nowIso() }) {
  const data = loadBindings(home);
  const hit = data.bindings.find((b) => b.id === toId);
  if (!hit) {
    return { ok: false, code: "unknown-id", message: `No binding ${toId}. Run mental remap to list.` };
  }
  const abs = resolve(gitRoot);
  appendHints(hit, { origin: normalizeOrigin(origin), path: abs, now });
  const moved = handOver(home, data, abs, toId, now);
  return moved.ok ? { ok: true, id: toId, binding: hit } : moved;
}

/**
 * This clone gets a new UUID. Other clones keep the old one.
 * @param {{ home: string, gitRoot: string, origin?: string | null, copyRoot?: string | null, newId?: () => string }} opts
 */
export function splitBinding(opts) {
  return withFileLock(bindingsLock(opts.home), () => splitBindingInner(opts));
}
function splitBindingInner({
  home,
  gitRoot,
  origin = null,
  now = nowIso(),
  newId = () => randomUUID(),
}) {
  const abs = resolve(gitRoot);
  const id = newId();
  const originN = normalizeOrigin(origin);
  const data = loadBindings(home);
  const name = abs.split(/[/\\]/).filter(Boolean).pop() || id;
  const binding = {
    id,
    name,
    origins: originN ? [originN] : [],
    paths: [abs],
    ...(existsSync(storeMarker(abs)) ? { store: "local" } : {}),
    updatedAt: now,
  };
  noteStore(binding, abs);
  data.bindings.push(binding);
  const moved = handOver(home, data, abs, id, now);
  return moved.ok ? { ok: true, id, binding, dest: projectSliceDir(home, id) } : moved;
}

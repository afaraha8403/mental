/**
 * `mental doctor` — PATH, where, bindings, ignore, skill presence.
 * Exit 3 when problems exist (still prints JSON).
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve as resolvePath } from "node:path";
import { spawnSync } from "node:child_process";
import { resolveBundle, findLocalMental } from "../lib/resolve.mjs";
import { loadBindings, userMentalDir } from "../lib/bindings.mjs";
import { checkMentalIgnored, ensureMentalExcluded, gitAvailable } from "../lib/ignore.mjs";
import {
  claudeDirFlags,
  skillsPresent,
  userTrackTargets,
  trackSkillPresent,
  hostRuleChecks,
  installSkills,
} from "../lib/install-skills.mjs";
import { leftoverBalakitMentalCount, findBalakitMental, purgeBalakitMental } from "../lib/legacy-balakit.mjs";
import { printResult, brandMark, useAsciiBrand } from "../lib/output.mjs";
import { doctorNextAction, formatDoctorNextLine } from "../lib/doctor-next.mjs";
import { CMD, VERSION } from "../lib/pkg.mjs";
import { isOptedInLocal } from "../lib/import-legacy.mjs";
import { findGitRoot } from "../lib/git.mjs";
import { checkIndexHealth, indexPath, listConcepts, refreshIndex, reindexBundle, repairLinks } from "../lib/index.mjs";
import { checkForUpdate, cmpSemver, updateHint } from "../lib/update.mjs";
import { hostPluginChecks } from "../lib/host-plugins.mjs";
import { DECISION_HEARTBEAT_CAP, listOpenDecisions, ensureSkeleton, latestJournalHandoff, localDate } from "../lib/okf.mjs";
import { parseDays, scanExpired, scanStale } from "../lib/stale.mjs";
import { detectUnlinkedSupersessions, scanBundleEvidence } from "../lib/evidence.mjs";
import { withBundleMeta } from "../lib/meta-cache.mjs";
import { runIdleMaintenance } from "./reindex.mjs";
import { getJev } from "../lib/jev.mjs";
import { deepChecks } from "../lib/doctor-deep.mjs";
import { repairHistory, summarizeRepair, DEFAULT_REPAIR_FILES, MAX_REPAIR_FILES } from "../lib/doctor-repair.mjs";
import { isBundleRoot } from "../lib/heartbeat.mjs";
import { FEATURES, listOptionals, loadConfig, markOptionalSeen, isFeatureOn } from "../lib/config.mjs";
import { networkStatus } from "../lib/network.mjs";
import { PERSONAL_LOCAL_ID, syncProblem } from "../lib/pro-run.mjs";
import { detectSkillHosts } from "../lib/hosts.mjs";
import { redactFileText, scanBundleSecrets } from "../lib/redact.mjs";
import { writeAtomic } from "../lib/atomic.mjs";
import { trailerHookInstalled } from "../lib/trailer.mjs";
import { hooksNeedRewrite } from "../lib/hooks.mjs";
import { missingMcpPaths } from "../lib/mcp-hosts.mjs";
import { formatDecideCallout, formatOptionalsTable } from "./option.mjs";
import { TIME_DB, formatHmm, glanceTime, listOrphanTimeDbs, runningHealth } from "../lib/time.mjs";
import { countParkHopsSinceMs, localDayStartMs } from "../lib/delta.mjs";
import { skillMetadataVersion } from "../lib/lockstep.mjs";
import {
  inspectLegacyBins,
  npmGlobalBinDir,
  npmGlobalPrefix,
} from "../lib/install-cli.mjs";

function check(id, ok, message, level = "error") {
  return { id, ok, level, message };
}

/**
 * Syncthing/Dropbox conflict copies of bindings.json.
 * @param {string} home
 */
function bindingsConflictFiles(home) {
  const dir = userMentalDir(home);
  if (!existsSync(dir)) return [];
  let names = [];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.filter((n) => {
    if (n === "bindings.json") return false;
    const lower = n.toLowerCase();
    if (!lower.includes("bindings")) return false;
    return /sync-conflict|conflicted copy|conflicted/i.test(n);
  });
}

/**
 * TTY mark: green when ok, warn glyph when a warn check failed, X only for errors.
 * @param {{ ok: boolean, level?: string }} c
 * @param {boolean} ascii
 */
function checkGlyph(c, ascii) {
  if (c.ok) return ascii ? "OK" : "✓";
  if (c.level === "warn") return ascii ? "!" : "⚠";
  return ascii ? "X" : "✖";
}

/**
 * Safe repairs only: home skill/rule copies, Balakit leftover purge, git excludes, skeleton.
 * Never --project, never optionals, never npm, never host plugin caches, never mental-repair.
 * @param {{ home: string, cwd: string, env: NodeJS.ProcessEnv, extraDirs?: string[] }} opts
 */
function applySafeDoctorFixes({ home, cwd, env, extraDirs }) {
  /** @type {string[]} */
  const applied = [];
  const ignore = ensureMentalExcluded({ home, env });
  if (ignore.ok) applied.push("ignore");
  const legacy = purgeBalakitMental({ home, projectDir: cwd });
  if (legacy.removed.length) applied.push("legacy-balakit");
  const installed = installSkills({ home, env, projectDir: null, force: true, extraDirs });
  applied.push("install");
  ensureSkeleton(userMentalDir(home), { name: "personal" });
  return {
    applied,
    written: installed.written,
    legacyRemoved: legacy.removed,
    project: false,
  };
}

/**
 * Links that Mental 0.17 and older wrote as `notes/x.md`, which only Mental itself can open.
 * Journals are history, so they are never edited.
 * @param {string} root
 * @param {{ fix?: boolean }} [opts]
 * @returns {{ links: number, files: string[] }} what was found, or repaired with `fix`
 */
function oldLinks(root, { fix = false } = {}) {
  /** @type {string[]} */
  const files = [];
  let links = 0;
  for (const c of listConcepts(root)) {
    if (c.type === "Journal") continue;
    const r = repairLinks(c.path, readFileSync(c.abs, "utf8"), (path) => existsSync(join(root, path)));
    if (!r.count) continue;
    if (fix) writeAtomic(c.abs, r.text);
    links += r.count;
    files.push(c.path);
  }
  return { links, files };
}

/**
 * Model-driven repair of historical data. Preview unless `--apply`. Never throws, never fails doctor.
 * @returns {Promise<{ repair: object | null, check: ReturnType<typeof check> }>}
 */
async function runRepair({ args, jev, home, env, cwd, bundle }) {
  const apply = args.flags?.apply === true;
  let target = bundle;
  if (apply) {
    const w = resolveBundle({ cwd, home, env, dir: args.dir ?? null, write: true });
    if (!w.ok || !isBundleRoot(w.data) || !w.data.root) {
      return { repair: null, check: check("jev-repair", false, `cannot write here: ${w.ok ? "no bundle" : w.error.message}`, "warn") };
    }
    target = w.data;
  }
  const rawFiles = args.flags?.limit;
  const files = rawFiles == null ? DEFAULT_REPAIR_FILES : Number.parseInt(String(rawFiles), 10);
  if (!Number.isInteger(files) || files < 1 || files > MAX_REPAIR_FILES) {
    return { repair: null, check: check("jev-repair", false, `--limit must be an integer from 1 to ${MAX_REPAIR_FILES}`, "warn") };
  }
  try {
    const r = await repairHistory({ jev, home, env, root: target.root, apply, files });
    if (apply && r.tags.applied + r.links.applied + r.stale.applied > 0) refreshIndex(target, home, env);
    if (!r.ok) return { repair: r, check: check("jev-repair", true, `skipped (model unavailable: ${r.reason})`, "info") };
    const pending = !apply && r.tags.proposals.length + r.links.results.length + r.stale.proposals.length > 0;
    return { repair: r, check: check("jev-repair", !pending, summarizeRepair(r), pending ? "warn" : "info") };
  } catch {
    return { repair: null, check: check("jev-repair", true, "skipped (error)", "info") };
  }
}

export async function cmdDoctor(args, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const home = args.home ?? process.env.HOME ?? process.env.USERPROFILE ?? null;
  const cwd = args.cwd ?? process.cwd();
  const env = args.env ?? process.env;
  const extraDirs = claudeDirFlags(args);
  const profileOpts = { extraDirs };
  const doFix = Boolean(args.flags?.fix);
  const doApply = args.flags?.apply === true;
  const doIdle = args.flags?.idle === true;
  const fixIgnore = Boolean(args.flags?.["fix-ignore"]) || doFix;
  if (doIdle) {
    const resolvedIdle = resolveBundle({ cwd, home, env, dir: args.dir ?? null, write: false });
    if (!resolvedIdle.ok || !resolvedIdle.data.id) {
      printResult(stdout, args, true, { idle: true, skipped: true, reason: "unbound" }, undefined, () => "idle check skipped (no bound project)");
      return 0;
    }
    const maint = runIdleMaintenance({
      root: resolvedIdle.data.root,
      id: resolvedIdle.data.id,
      gitRoot: resolvedIdle.data.gitRoot,
      home,
      env,
    });
    const ok = Boolean(maint.skipped || maint.indexed?.ok);
    printResult(
      stdout,
      args,
      ok,
      { idle: true, where: resolvedIdle.data, ...maint },
      ok ? undefined : { code: "index", message: maint.indexed?.error || "idle maintenance failed" },
      (d) =>
        d.skipped
          ? "idle doctor skipped (lock busy)"
          : `idle doctor ok: ${d.indexed.concepts} concept(s), ${d.triage.likelyDone} likely done, ${d.triage.aged30} aged >=30d, ${d.triage.unlinkedSupersessions} unlinked supersession(s)`,
    );
    return ok ? 0 : 1;
  }
  /** @type {object | null} */
  let repair = null;
  /** @type {Array<{ oldPath: string, oldTitle: string, by: string, byTitle: string, confidence: string, reason: string, score: number }>} */
  let unlinkedSupersessions = [];
  /** @type {Array<{ path: string, type: string, title: string, warnings: Array<Record<string, unknown>> }>} */
  let evidenceDrifted = [];

  /** @type {ReturnType<typeof applySafeDoctorFixes> | null} */
  let fix = null;
  if (doFix && home) {
    fix = applySafeDoctorFixes({ home, cwd, env, extraDirs });
  }

  /** @type {ReturnType<typeof check>[]} */
  const checks = [];

  if (!home) {
    checks.push(check("home", false, "HOME unset; no writes"));
  } else {
    checks.push(check("home", true, home));
  }

  checks.push(
    check("git", gitAvailable({ env }), gitAvailable({ env }) ? "git on PATH" : "git missing"),
  );

  if (fixIgnore && home) {
    const r = ensureMentalExcluded({ home, env });
    checks.push(
      check(
        "fix-ignore",
        Boolean(r.ok),
        r.ok ? `excludes: ${r.file}` : r.reason || "fix-ignore failed",
      ),
    );
  }

  const resolved = resolveBundle({
    cwd,
    home,
    env,
    dir: args.dir ?? null,
    write: false,
  });
  if (resolved.ok) {
    checks.push(check("where", true, `${resolved.data.mode} ${resolved.data.root}`));
    if (resolved.data.mode === "local") {
      const ign = checkMentalIgnored({ cwd, env });
      checks.push(
        check(
          "local-ignore",
          ign.liveIgnored === true,
          ign.liveIgnored
            ? ".mental/ is ignored"
            : "local .mental/ is NOT ignored — run mental doctor --fix-ignore",
        ),
      );
    }
    if (resolved.data.id) {
      const file = indexPath(home, resolved.data.id, env);
      let health = checkIndexHealth(file);
      let rebuildError = null;
      if (fix && health.corrupt && isBundleRoot(resolved.data) && resolved.data.root) {
        const rebuilt = reindexBundle({ root: resolved.data.root, id: resolved.data.id, home, env, full: true });
        if (rebuilt.ok) {
          fix.applied.push("index");
          health = checkIndexHealth(file);
        } else {
          rebuildError = rebuilt.error || "reindex failed";
        }
      }
      if (health.corrupt) {
        const detail = rebuildError ? `rebuild failed: ${rebuildError}` : (health.error || "file is not a database");
        checks.push(
          check(
            "index",
            false,
            `corrupt sqlite index (${detail}) — run \`${CMD} reindex\` or \`${CMD} doctor --fix\``,
            "error",
          ),
        );
      } else {
        checks.push(
          check(
            "index",
            true,
            health.exists ? `sqlite ${file}` : "no sqlite index yet — run mental where or mental reindex",
            health.exists ? "info" : "warn",
          ),
        );
      }
    }
  } else {
    checks.push(check("where", false, resolved.error.message));
  }

  if (home) {
    const prefix = npmGlobalPrefix(env);
    const npmBinDir = prefix ? npmGlobalBinDir(prefix) : null;
    const launchers = inspectLegacyBins(home, { excludeDir: npmBinDir });
    if (launchers.owned.length) {
      const unsafe = launchers.owned.filter((item) => item.unsafe);
      const repair = process.platform === "win32" ? "mental-repair.cmd" : "mental-repair";
      checks.push(
        check(
          "cli-shadow",
          false,
          unsafe.length
            ? `${unsafe.length} legacy launcher(s) can resolve to cli.mjs before npm (${unsafe.map((item) => item.path).join(", ")}). Run \`${repair}\`.`
            : `${launchers.owned.length} legacy Mental launcher(s) still shadow npm (${launchers.owned.map((item) => item.path).join(", ")}). Run \`${repair}\`.`,
          unsafe.length ? "error" : "warn",
        ),
      );
    }
    if (launchers.unknown.length) {
      checks.push(
        check(
          "cli-shadow-unknown",
          true,
          `preserving unknown launcher path(s): ${launchers.unknown.map((item) => item.path).join(", ")}`,
          "warn",
        ),
      );
    }

    /** @type {ReturnType<typeof loadBindings> | null} */
    let bindings = null;
    try {
      bindings = loadBindings(home);
      checks.push(check("bindings", true, `${bindings.bindings.length} binding(s)`));
    } catch (err) {
      checks.push(check("bindings", false, err instanceof Error ? err.message : String(err)));
    }

    const conflicted = bindingsConflictFiles(home);
    if (conflicted.length > 0) {
      checks.push(
        check(
          "bindings-conflict",
          false,
          `conflict copy of bindings.json (${conflicted.join(", ")}); live folder sync is unsupported — use mental backup / mental restore`,
          "warn",
        ),
      );
    }

    checks.push(
      check(
        "skills",
        skillsPresent(home, env, profileOpts),
        skillsPresent(home, env, profileOpts)
          ? "skill present in a user agent dir"
          : `run \`${CMD} install\``,
      ),
    );
    const gitRoot = resolved.ok ? resolved.data.gitRoot : findGitRoot(cwd, { env });
    for (const extra of hostRuleChecks({ home, gitRoot, env, extraDirs })) {
      checks.push(check(extra.id, extra.ok, extra.message, extra.level));
    }
    for (const extra of hostPluginChecks({ home, env, version: VERSION, extraDirs })) {
      checks.push(check(extra.id, extra.ok, extra.message, extra.level));
    }

    const leftover = findLocalMental(cwd, { home, gitRoot });
    if (leftover && !isOptedInLocal(leftover)) {
      const leftoverAbs = resolvePath(leftover);
      const imported = Boolean(
        bindings?.bindings.some(
          (x) => x.legacyImportedFrom && resolvePath(x.legacyImportedFrom) === leftoverAbs,
        ),
      );
      checks.push(
        check(
          "legacy-import",
          true,
          imported
            ? `leftover ${leftover} still on disk; already imported into ~/.mental/projects (not deleted)`
            : `leftover ${leftover} will import into ~/.mental/projects on next write (status/journal/install)`,
          "warn",
        ),
      );
    }

    const leftoverWiring = leftoverBalakitMentalCount({ home, projectDir: gitRoot || cwd });
    if (leftoverWiring > 0) {
      const found = findBalakitMental({ home, projectDir: gitRoot || cwd });
      const sample = [
        ...found.skills,
        ...found.rules,
        ...found.plugins,
        ...found.blocks.map((b) => b.file),
      ]
        .slice(0, 4)
        .join(", ");
      checks.push(
        check(
          "legacy-balakit",
          false,
          `Balakit Mental skill/rule still present (${sample}). Run \`${CMD} install\` to remove it.`,
          "warn",
        ),
      );
    }
  }

  if (resolved.ok && isBundleRoot(resolved.data) && resolved.data.root) {
    const days = parseDays(args.flags?.days);
    const stale = scanStale(resolved.data.root, { days });
    if (stale.attention.length) {
      const sample = stale.attention.map((a) => a.title).slice(0, 3).join(", ");
      checks.push(
        check(
          "stale-attention",
          false,
          `${stale.attention.length} open/later attention older than ${days}d (${sample})`,
          "warn",
        ),
      );
    }
    if (stale.decisions.length) {
      const sample = stale.decisions.map((d) => d.title).slice(0, 3).join(", ");
      checks.push(
        check(
          "stale-decision",
          false,
          `${stale.decisions.length} open/deferred decision(s) older than ${days}d (${sample})`,
          "warn",
        ),
      );
    }
    const expired = scanExpired(resolved.data.root);
    if (expired.length) {
      const sample = expired.slice(0, 3).map((e) => `${e.title}, ${e.until}`).join("; ");
      checks.push(
        check(
          "expired",
          false,
          `${expired.length} note(s) or decision(s) past their own date (${sample}). Still true: \`${CMD} confirm <path> --until <day|none>\`. Over: \`${CMD} obsolete <path>\`.`,
          "warn",
        ),
      );
    }
    const untagged = listConcepts(resolved.data.root).filter((c) => c.tags.length === 0);
    if (untagged.length) {
      const sample = untagged.slice(0, 3).map((c) => c.path).join(", ");
      const extra = untagged.length > 3 ? `, +${untagged.length - 3}` : "";
      checks.push(
        check(
          "untagged",
          false,
          `${untagged.length} file(s) have no topic tag (${sample}${extra}). Pass --tag on an update of that title.`,
          "warn",
        ),
      );
    }
    const openN = listOpenDecisions(resolved.data.root).length;
    if (openN > DECISION_HEARTBEAT_CAP) {
      checks.push(
        check(
          "decision-budget",
          false,
          `${openN} open/deferred decisions (heartbeat cap ${DECISION_HEARTBEAT_CAP})`,
          "warn",
        ),
      );
    }
    unlinkedSupersessions = withBundleMeta({ home, env }, () => detectUnlinkedSupersessions(resolved.data.root).pairs);
    if (unlinkedSupersessions.length) {
      const sample = unlinkedSupersessions.slice(0, 3).map((p) => `${p.oldPath} -> ${p.by}`).join("; ");
      checks.push(
        check(
          "unlinked-supersede",
          false,
          `${unlinkedSupersessions.length} decision/note(s) look superseded in prose without a link (${sample}). Review and run \`${CMD} supersede <old> --by <new>\`.`,
          "warn",
        ),
      );
    }
    const checkRemote = args.flags?.["check-remote"] === true && !args.flags?.offline;
    evidenceDrifted = await scanBundleEvidence(resolved.data.root, {
      gitRoot: resolved.data.gitRoot,
      env,
      home,
      checkRemote,
    });
    if (evidenceDrifted.length) {
      const sample = evidenceDrifted
        .slice(0, 3)
        .map((e) => `${e.path} (${e.warnings.map((w) => w.kind).join(", ")})`)
        .join("; ");
      checks.push(
        check(
          "evidence-drift",
          false,
          `${evidenceDrifted.length} record(s) have changed or missing evidence (${sample}). Verify each before relying on it.`,
          "warn",
        ),
      );
    }
  }

  if (home && !args.flags?.offline) {
    const jev = getJev(home, env, { cwd: args.cwd, root: args.dir });
    if (jev) {
      const bundle = resolved.ok && isBundleRoot(resolved.data) ? resolved.data : null;
      const slice = Boolean(bundle) && jev.mayRead(bundle.root);
      checks.push(
        ...(await deepChecks({
          jev,
          home,
          env,
          root: bundle?.root ?? null,
          slice,
          days: parseDays(args.flags?.days),
          skipTags: slice,
        })),
      );
      if (slice) {
        const r = await runRepair({ args, jev, home, env, cwd, bundle });
        repair = r.repair;
        checks.push(r.check);
      }
    } else if (doApply) {
      checks.push(check("jev-repair", false, `--apply needs a decision model (${CMD} option decide key <KEY>); nothing written`, "warn"));
    }
  } else if (doApply) {
    checks.push(check("jev-repair", false, "--apply needs a decision model and no --offline; nothing written", "warn"));
  }

  const upd = checkForUpdate({ env });
  if (!upd.skipped && upd.latest) {
    const behind = cmpSemver(upd.latest, VERSION) > 0;
    checks.push(
      check(
        "update",
        !behind,
        behind ? updateHint(VERSION, upd.latest) : `CLI ${VERSION} (npm ${upd.latest})`,
        behind ? "warn" : "info",
      ),
    );
  }

  if (home) {
    const cfg = loadConfig(home);
    if (cfg.corrupt) {
      checks.push(check("config", false, "config.json is corrupt; optional features stay off", "warn"));
    }
    if (!cfg.corrupt && isFeatureOn(home, "hooks", null)) {
      const outdated = hooksNeedRewrite(home, env, profileOpts);
      checks.push(
        check(
          "hooks",
          !outdated,
          outdated
            ? `hooks are on but out of date (a session-start entry is missing or old, or the activity hooks do not match Track). Run \`${CMD} hooks on\` to rewrite them in place.`
            : "hooks are installed and match Track",
          outdated ? "warn" : "info",
        ),
      );
    }
    if (!cfg.corrupt && isFeatureOn(home, "mcp", null)) {
      const missingMcp = missingMcpPaths(home, env, profileOpts);
      checks.push(
        check(
          "mcp",
          missingMcp.length === 0,
          missingMcp.length
            ? `MCP is on but missing from ${missingMcp.join(", ")}. Run \`${CMD} option mcp on\` to sync every profile.`
            : "MCP is registered in every host and Claude profile",
          missingMcp.length ? "warn" : "info",
        ),
      );
    }
    const gitRoot = resolved.ok ? resolved.data.gitRoot : findGitRoot(cwd, { env });
    if (gitRoot) {
      const ls = spawnSync("git", ["-C", gitRoot, "ls-files", "-z"], { encoding: "utf8", env, windowsHide: true });
      if (ls.status === 0) {
        const tracked = (ls.stdout || "").split("\0").filter((f) => /(^|\/)time\.sqlite(-wal|-shm)?$/.test(f));
        if (tracked.length) {
          checks.push(
            check("time-git", false, `time.sqlite is git-tracked (${tracked[0]}). Hours must never be in git.`),
          );
        }
      }
    }
    const leftover = findLocalMental(cwd, {
      home,
      gitRoot: resolved.ok ? resolved.data.gitRoot : findGitRoot(cwd, { env }),
    });
    if (leftover && existsSync(join(leftover, TIME_DB)) && !isOptedInLocal(leftover)) {
      const ign = checkMentalIgnored({ cwd, env });
      if (ign.liveIgnored !== true) {
        checks.push(
          check(
            "time-leftover",
            false,
            `leftover ${leftover}/${TIME_DB} is not gitignored — will not copy hours into a tracked folder`,
          ),
        );
      }
    }
    if (resolved.ok && resolved.data.mode === "local") {
      checks.push(
        check(
          "store-local",
          true,
          "binding store=local — other clones of this origin still write the home slice",
          "warn",
        ),
      );
    }
    if (resolved.ok && (resolved.data.mode === "env" || args.dir)) {
      checks.push(
        check("mental-dir", true, "MENTAL_DIR/--dir hours live here; uninstall --delete-data does not wipe it", "warn"),
      );
    }
    try {
      const bindings = loadBindings(home);
      const live = new Set(bindings.bindings.map((b) => b.id));
      const orphans = listOrphanTimeDbs(join(userMentalDir(home), "projects"), live);
      if (orphans.length) {
        checks.push(
          check("time-orphan", true, `${orphans.length} orphan projects/*/time.sqlite (remap leftover)`, "warn"),
        );
      }
    } catch {
      // bindings already checked
    }
    if (resolved.ok && isBundleRoot(resolved.data)) {
      const health = runningHealth(resolved.data.root);
      if (health.staleCount > 0) {
        checks.push(
          check(
            "time-running",
            false,
            `${health.staleCount} stale running interval(s) idle ${formatHmm(health.idleMinutes)} since last heartbeat`,
            "warn",
          ),
        );
      } else if (health.count > 0) {
        checks.push(check("time-running", true, `${health.count} running interval(s) in time.sqlite`, "info"));
      }
      if (home && isFeatureOn(home, "track", resolved.data.id || null)) {
        const hopsToday = countParkHopsSinceMs(resolved.data.root, localDayStartMs());
        const handoff = latestJournalHandoff(resolved.data.root);
        const hopToday = Boolean(handoff?.when?.date && handoff.when.date === localDate());
        const glance = glanceTime(resolved.data.root);
        const noClock =
          glance.ok && glance.data.runningCount === 0 && glance.data.stoppedToday.length === 0;
        if (noClock && (hopsToday > 0 || hopToday)) {
          checks.push(
            check(
              "time-unclocked",
              false,
              "track on; work today with no clock row (ledger accepts rows; agents call mental track start)",
              "warn",
            ),
          );
        }
      }
    }
    const trackTargets = userTrackTargets(home, env, profileOpts);
    const present = trackTargets.skills.filter((d) => existsSync(join(d, "SKILL.md")));
    if (present.length && present.length < trackTargets.skills.length) {
      checks.push(
        check("track-skill-drift", true, "mental-track skill present in some agent dirs but not all", "warn"),
      );
    }
    if (trackSkillPresent(home, env, profileOpts)) {
      let worst = null;
      for (const dest of trackTargets.skills) {
        const file = join(dest, "SKILL.md");
        if (!existsSync(file)) continue;
        try {
          const v = skillMetadataVersion(readFileSync(file, "utf8"));
          if (v && (worst === null || cmpSemver(v, worst) < 0)) worst = v;
        } catch {
          // fail open per copy
        }
      }
      if (worst && cmpSemver(worst, VERSION) < 0) {
        checks.push(
          check("track-skill-version", true, `mental-track skill ${worst}; CLI ${VERSION}. Run \`${CMD} install\`.`, "warn"),
        );
      }
    }
  }

  const network = home ? networkStatus(home, resolved.ok ? resolved.data.id : null, args.env ?? process.env) : [];
  const leaving = network.filter((row) => row.network && row.active).map((row) => row.id);
  checks.push(
    check(
      "network",
      true,
      leaving.length ? `can leave this machine when on: ${leaving.join(", ")}` : "nothing leaves this machine",
      "info",
    ),
  );
  const sync = home && resolved.ok ? syncProblem(home, resolved.data.id ?? PERSONAL_LOCAL_ID, args.env ?? process.env) : null;
  if (sync) checks.push(check("sync", false, `${sync.code}: ${sync.message}${sync.since ? ` Last good sync: ${sync.since}.` : ""}`, "warn"));
  const hosts = home ? detectSkillHosts(home, args.cwd ?? process.cwd()) : [];
  // A host reads the skill from any one of its paths, so warn only when none of them has it.
  const hostMissing = hosts.filter((h) => !h.paths.some((p) => p.state === "ok"));
  if (hosts.length) {
    checks.push(
      check(
        "hosts",
        hostMissing.length === 0,
        hostMissing.length
          ? `skill path missing for ${hostMissing.map((h) => h.id).join(", ")}`
          : `${hosts.length} detected host(s) can read the skill`,
        hostMissing.length ? "warn" : "info",
      ),
    );
  }
  if (resolved.ok && resolved.data.root) {
    let secrets = scanBundleSecrets(resolved.data.root);
    if (fix && secrets.length) {
      for (const hit of secrets) {
        const abs = join(resolved.data.root, hit.path);
        try {
          const next = redactFileText(readFileSync(abs, "utf8"));
          writeAtomic(abs, next.text);
        } catch {
          // leave the file; the check below still reports it
        }
      }
      secrets = scanBundleSecrets(resolved.data.root);
    }
    checks.push(
      check(
        "secrets",
        secrets.length === 0,
        secrets.length
          ? `${secrets.length} file(s) match a credential shape (${[...new Set(secrets.flatMap((s) => s.kinds))].join(", ")})`
          : "no credential shapes in the bundle",
        secrets.length ? "warn" : "info",
      ),
    );
    const repaired = fix ? oldLinks(resolved.data.root, { fix: true }) : null;
    if (fix && repaired?.links) {
      fix.applied.push("links");
      refreshIndex(resolved.data, home, env);
    }
    const old = repaired ? { links: 0, files: [] } : oldLinks(resolved.data.root);
    checks.push(
      check(
        "links",
        old.links === 0,
        old.links
          ? `${old.links} link(s) in ${old.files.length} file(s) open only inside Mental. \`${CMD} doctor --fix\` rewrites them for any Markdown viewer.`
          : repaired?.links
            ? `rewrote ${repaired.links} link(s) in ${repaired.files.length} file(s) for any Markdown viewer`
            : "links between records open in any Markdown viewer",
        old.links ? "warn" : "info",
      ),
    );
    const trailerOn = Boolean(home && resolved.data.id && isFeatureOn(home, "trailer", resolved.data.id));
    const hook = resolved.data.gitRoot ? trailerHookInstalled(resolved.data.gitRoot, args.env ?? process.env) : false;
    checks.push(
      check(
        "trailer",
        !trailerOn || hook,
        trailerOn ? (hook ? "prepare-commit-msg installed" : "trailer is on but the hook is missing") : "off",
        trailerOn && !hook ? "warn" : "info",
      ),
    );
  }

  const optionals = home ? listOptionals(home, resolved.ok ? resolved.data.id : null) : { optionals: [] };
  if (home) for (const id of FEATURES) markOptionalSeen(home, id);

  const problems = checks.filter((c) => !c.ok && c.level === "error");
  const next = doctorNextAction({
    checks,
    alreadyFixed: Boolean(fix),
    platform: process.platform,
  });
  const data = {
    checks,
    where: resolved.ok ? resolved.data : null,
    problems: problems.length,
    optionals: optionals.optionals,
    network,
    hosts,
    next,
    ...(repair ? { repair } : {}),
    ...(unlinkedSupersessions.length ? { unlinkedSupersessions } : {}),
    ...(evidenceDrifted.length ? { evidence: evidenceDrifted } : {}),
    ...(fix ? { fix } : {}),
  };
  const ok = problems.length === 0;
  printResult(
    stdout,
    args,
    ok,
    data,
    ok
      ? undefined
      : {
          code: "doctor-failed",
          message: `${problems.length} problem(s)`,
          hint: next
            ? `next: ${next.command}`
            : (problems[0]?.message ?? `Run \`${CMD} doctor --fix\`.`),
        },
    (d) => {
      const ascii = useAsciiBrand(args.env ?? process.env, args);
      const callout = formatDecideCallout(home, { ascii });
      const fixLine =
        d.fix?.applied?.length
          ? `fixed: ${d.fix.applied.join(", ")}\n`
          : "";
      return (
        fixLine +
        d.checks.map((c) => `${checkGlyph(c, ascii)} ${c.id}: ${c.message}`).join("\n") +
        `\n${formatOptionalsTable(d.optionals)}` +
        (problems.length ? `\n${problems.length} problem(s)` : `\n${brandMark(args.env ?? process.env, args)} doctor clean`) +
        formatDoctorNextLine(d.next) +
        (callout ? `\n\n${callout}` : "")
      );
    },
  );
  return problems.length ? 3 : 0;
}

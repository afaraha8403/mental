/**
 * Mental for Claude Code — the in-session panel (Claude Code mods, 2.1.287+).
 *
 * Draws a band above the prompt (status, resume point, what needs you, a
 * receipt when Mental writes) and a `/mental` pane: where to pick up, Park and
 * Hand off, what needs you, this session, the clock, and read-only browsing of
 * journals, decisions and notes (`mental list` / `mental show`). Every surface
 * draws the same native tree (`lib/views.mjs` over `lib/model.mjs`); Claude
 * Desktop adds the logo and a Mental button in the prompt footer.
 * It reads the thread through `mental heartbeat --json --passive` and never
 * writes itself: Park and Hand off send a prompt (Desktop) or fill it (terminal)
 * so the agent records them through the skill. Hide only silences the footer.
 *
 * Runs in the mods sandbox: web globals only, no Node, no timers but `$.clock`.
 */

import {
  bandModelOf,
  isWriteCommand,
  mentalCommandOf,
  needsLabelOf,
  needsOf,
  newSession,
  noteContext,
  noteEdit,
  noteReceipt,
  noteTurnComplete,
  paneModelOf,
  receiptOf,
  viewModelOf,
  visibleNeedsOf,
  EDIT_TOOLS,
  RECEIPT_MS,
} from "./lib/model.mjs";
import { renderBand, renderFooter, renderPane, renderRoute } from "./lib/views.mjs";
import { toolRowDesktop } from "./lib/desktop.mjs";
import { toolCardOf } from "./lib/toolcard.mjs";

const PANE_ID = "mental";
const PANE_TITLE = "Mental";
const DOCK_MIN_COLUMNS = 110;
// Sites where the AbovePrompt band draws (the engine raises it on the terminal;
// a Desktop build that raises it too gets the rich band).
const BAND_SURFACES = ["terminal", "desktop"];
// Surfaces that draw `Svg`, so they get the rich cards instead of text rows.
// `mobile` is left alone: the host draws its own.
const RICH_SURFACES = ["desktop", "vscode"];
const DEBOUNCE_MS = 15_000;
const TURN_REFRESH_MS = 1_500;
const FRAME_MS = 600;
// How long until Mental is read again, by how long the session has been quiet. Each read starts
// processes, and people leave a dozen sessions open, so a quiet session slows down. A new turn, a
// Mental write or opening the pane reads again at once.
const PACE = [
  { quietMs: 5 * 60_000, open: 20_000, closed: 60_000 },
  { quietMs: 30 * 60_000, open: 60_000, closed: 5 * 60_000 },
  { quietMs: Infinity, open: 5 * 60_000, closed: 15 * 60_000 },
];
// Sessions opened together must not all read at the same moment.
const JITTER = 0.2;
const HEARTBEAT_TIMEOUT_MS = 10_000;
const STORE_OPEN_KEY = "open";
const STORE_DISMISSED_KEY = "dismissed";
const REOPEN_MS = 800;
const PARK_PROMPT = "Park this session in Mental";
const HANDOFF_PROMPT = "Hand off this session in Mental";
const TRACK_START_PROMPT = "Start the Mental time clock for this work";
const TRACK_STOP_PROMPT = "Stop the Mental time clock";
const NEEDS_PROMPT =
  "In Mental, list everything that needs me right now (open threads, concerns, decisions). Walk me through them one at a time and help me settle each.";
const DASH_TIMEOUT_MS = 8_000;
const DASH_RECHECK_MS = 2_500;
const DASH_STARTING_MS = 20_000;

// `Text` size/weight, `Button` variant and `Markdown` draw from this release;
// on an older one a tree that sets them does not draw at all.
const TYPOGRAPHY_SINCE = "2.1.299";

const COMMAND_SPEC = {
  name: "mental",
  description: "Toggle the Mental panel: resume point, residue, decisions, this session",
  immediate: true,
};

/** Parse heartbeat stdout (may carry a leading warning line). */
export function heartbeatOf(stdout) {
  const text = String(stdout || "");
  const start = text.indexOf("{");
  if (start < 0) return null;
  try {
    return JSON.parse(text.slice(start));
  } catch {
    return null;
  }
}

/**
 * Launchers for a Mental command. The plugin ships the CLI (no dependencies),
 * so with a plugin root only that runs; without one, the global install.
 * @param {string} root
 * @param {string[]} tail
 */
export function cliArgvs(root, tail) {
  if (root) return [["node", `${String(root).replace(/[\\/]+$/, "")}/bin/cli.mjs`, ...tail]];
  return [["mental", ...tail], ["mental.cmd", ...tail]];
}

/** The first non-empty line of process output. */
function firstLineOf(text) {
  return (
    String(text || "")
      .split("\n")
      .map((l) => l.trim())
      .find(Boolean) || ""
  );
}

/**
 * True when `version` (as `claude --version` prints it) is `min` or later.
 * @param {string} version
 * @param {string} min
 */
export function versionAtLeast(version, min) {
  const parse = (v) => (String(v).match(/^(\d+)\.(\d+)\.(\d+)/) || []).slice(1).map(Number);
  const a = parse(version);
  const b = parse(min);
  if (a.length !== 3) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
}

/**
 * Milliseconds until the next read of Mental.
 * @param {{ isOpen: boolean, quietMs: number, random?: number }} o random: 0 to 1
 */
export function refreshDelayOf({ isOpen, quietMs, random = Math.random() }) {
  const pace = PACE.find((p) => quietMs < p.quietMs) || PACE[PACE.length - 1];
  return Math.round((isOpen ? pace.open : pace.closed) * (1 - JITTER + 2 * JITTER * random));
}

/**
 * One line when this panel's CLI is behind the released version, else "". The plugin runs its own
 * copy of the CLI, so updating the global one does not change it.
 * @param {any} hb heartbeat envelope
 * @param {string} root plugin folder, or "" when the global CLI runs
 */
export function skewNoticeOf(hb, root) {
  const { current, latest } = hb?.update ?? {};
  if (typeof current !== "string" || typeof latest !== "string") return "";
  const fix = root ? "claude plugin update mental@mental" : "npm i -g @balacode/mental";
  return `Mental ${root ? "plugin" : "CLI"} ${current} · ${latest} is out. Run \`${fix}\``;
}

/** @param {string} root */
export function heartbeatArgvs(root) {
  return cliArgvs(root, ["heartbeat", "--json", "--passive"]);
}

/** argv for the thread of recent hops the Desktop console draws. */
export function briefArgvs(root) {
  return cliArgvs(root, ["brief", "--json", "--hops", "8"]);
}

/**
 * argv for the dashboard helper (`claude-mod/dash.mjs`), or null without a plugin root.
 * @param {string} root
 * @param {string[]} args
 */
export function dashArgv(root, args) {
  if (!root) return null;
  return ["node", `${String(root).replace(/[\\/]+$/, "")}/claude-mod/dash.mjs`, ...args];
}

/**
 * What `dash.mjs probe` found: any running dashboard serves every project.
 * @param {{ exitCode: number, stdout: string } | null} r
 * @returns {{ state: "running" | "stopped", url: string }}
 */
export function dashProbeOf(r) {
  const got = r && r.exitCode === 0 ? heartbeatOf(r.stdout) : null;
  if (!got || got.serving !== true || typeof got.url !== "string") return { state: "stopped", url: "" };
  return { state: "running", url: got.url };
}

/**
 * The browser address of this project's Today view on a running dashboard.
 * Spelled with `localhost`, the only `http:` host a Desktop `Link` opens.
 * @param {string} url the dashboard root, e.g. `http://127.0.0.1:3847/`
 * @param {string | null} projectId
 */
export function dashHrefOf(url, projectId) {
  if (!url) return "";
  const base = url.replace(/^http:\/\/(?:127\.0\.0\.1|\[::1\])(?=[:/])/, "http://localhost");
  return projectId ? `${base}#/today?p=${encodeURIComponent(projectId)}` : base;
}

/**
 * The engine calls the panel needs, each spelled `$.noun.verb(...)` at its
 * call site (the mods validator forbids holding `$` itself).
 * @typedef {{
 *   run: (argv: string[], init?: object) => Promise<{ exitCode: number, stdout: string, stderr: string }>,
 *   after: (ms: number, fn: () => void) => { cancel: () => void },
 *   every: (ms: number, fn: () => void) => { cancel: () => void },
 *   invalidate: () => void,
 *   open: (args: object) => Promise<unknown>,
 *   close: (args: object) => Promise<unknown>,
 *   fill: (args: object) => Promise<{ isFilled?: boolean } | undefined>,
 *   toast: (text: string) => void,
 *   storeSet: (key: string, value: unknown) => Promise<unknown>,
 * }} Host
 */

/** @type {import('claude-code').Register} */
export const register = (on) => {
  /** @type {Host | null} */
  let host = null;
  let cwd = "";
  let root = "";
  let s = newSession(Date.now());
  /** @type {any} */
  let vm = null;
  /** `mental brief` output for the console's thread; Desktop only, read while the pane is open. */
  let brief = null;
  let updatedAt = null;
  let error = "";
  let isPaneOpen = false;
  let isFullscreen = false;
  let isRich = false;
  let typography = false;
  let bandSeen = false;
  /** @type {string | null} */
  let projectId = null;
  /** @type {{ state: "running" | "starting" | "stopped" | "unknown", url: string, since: number }} */
  let dash = { state: "unknown", url: "", since: 0 };
  let frame = 0;
  let inFlight = false;
  let queued = false;
  let notice = "";
  /** The one pending read of Mental. Every trigger moves this deadline earlier or leaves it. */
  /** @type {{ at: number, cancel: () => void } | null} */
  let due = null;
  /** Counts session starts and ends, so a read that outlives its session changes nothing. */
  let epoch = 0;
  let hasEnded = false;
  let lastActiveAt = Date.now();
  /** @type {{ cancel: () => void } | null} */
  let breath = null;
  /** @type {{ cancel: () => void } | null} */
  let receiptTimer = null;
  let lastSig = "";
  /** Needs the person hid from the footer and band (still shown in the panel). */
  let dismissed = new Set();
  /** @type {any[]} */
  let nav = [];
  /** What each pressable row of the open pane does, by its Client key; rebuilt on every draw. */
  let rowActions = new Map();
  /** Set once a row Client fails on this host; rows are drawn native from then on. */
  let clientFailed = false;
  /** @type {any} */
  let route = null;
  let routeSeq = 0;

  const nowOf = () => Date.now();

  function redraw() {
    try {
      host?.invalidate();
    } catch {
      /* the session may be gone */
    }
  }

  /** A press handler that never leaves a rejection behind: a failure becomes a toast. */
  function safely(task) {
    return () => {
      Promise.resolve()
        .then(task)
        .catch((err) => {
          try {
            host?.toast(`Mental: ${err instanceof Error ? err.message : String(err)}`);
          } catch {
            /* the session may be gone */
          }
        });
    };
  }

  async function runHeartbeat() {
    let lastError = "";
    for (const argv of heartbeatArgvs(root)) {
      try {
        const init = cwd ? { cwd, timeoutMs: HEARTBEAT_TIMEOUT_MS } : { timeoutMs: HEARTBEAT_TIMEOUT_MS };
        const r = await host.run(argv, init);
        const hb = heartbeatOf(r.stdout);
        if (hb?.ok === false) return { hb: null, error: String(hb.error?.message || hb.error?.code || "Mental reported an error") };
        if (hb) return { hb, error: "" };
        lastError = firstLineOf(r.stderr) || firstLineOf(r.stdout) || `mental exited with code ${r.exitCode}`;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }
    return { hb: null, error: lastError || "Mental did not answer" };
  }

  /** The first launcher that prints JSON, or null. Never throws. */
  async function runJson(argvs) {
    for (const argv of argvs) {
      try {
        const r = await host.run(argv, cwd ? { cwd, timeoutMs: HEARTBEAT_TIMEOUT_MS } : { timeoutMs: HEARTBEAT_TIMEOUT_MS });
        const got = heartbeatOf(r.stdout);
        if (got?.ok) return got;
      } catch {
        /* the next launcher, or nothing */
      }
    }
    return null;
  }

  async function refresh() {
    if (!host || hasEnded) return;
    due?.cancel();
    due = null;
    if (inFlight) {
      queued = true;
      return;
    }
    inFlight = true;
    const mine = epoch;
    try {
      const { hb, error: err } = await runHeartbeat();
      if (mine !== epoch) return;
      if (hb) {
        vm = viewModelOf(hb, nowOf());
        projectId = typeof hb.data?.id === "string" ? hb.data.id : null;
        error = "";
        notice = skewNoticeOf(hb, root);
        updatedAt = nowOf();
      } else {
        error = err;
        if (!vm) vm = { linked: false };
      }
      // Only the pane shows the dashboard state and the recent hops.
      if (isRich && isPaneOpen) await probeDash();
      if (isRich && isPaneOpen && hb && mine === epoch) brief = (await runJson(briefArgvs(root))) || brief;
    } finally {
      if (mine === epoch) settle();
    }
  }

  /** After a read: draw what changed, then plan the next read. */
  function settle() {
    inFlight = false;
    pruneDismissed();
    // Redraw only when something on screen changed, so a refresh never
    // repaints the pane under a scrolling finger.
    const sig = signatureOf();
    if (sig !== lastSig) {
      lastSig = sig;
      redraw();
    }
    if (queued) {
      queued = false;
      void refresh();
    } else {
      planRefresh();
    }
  }

  function planRefresh() {
    refreshSoon(refreshDelayOf({ isOpen: isRich && isPaneOpen, quietMs: s.working ? 0 : nowOf() - lastActiveAt }));
  }

  function signatureOf() {
    return JSON.stringify([
      vm,
      error,
      notice,
      dash.state,
      brief?.data?.hops?.[0]?.time ?? null,
      Math.floor(nowOf() / 60_000),
      route ? [route.view, route.status] : null,
    ], (k, v) => (k === "handoffAge" ? undefined : v));
  }

  /** Forget hidden needs that are gone, so a concern that comes back shows again. */
  function pruneDismissed() {
    if (!dismissed.size || !vm?.linked) return;
    const listed = new Set(needsOf(vm).items.map((x) => x.key));
    const kept = [...dismissed].filter((k) => listed.has(k));
    if (kept.length === dismissed.size) return;
    dismissed = new Set(kept);
    void host?.storeSet(STORE_DISMISSED_KEY, kept).catch(() => undefined);
  }

  /** Hide what the footer and band show now. The panel and Mental keep everything. */
  function dismissNeeds() {
    if (!host || !vm?.linked) return;
    const keys = visibleNeedsOf(vm, dismissed).items.map((x) => x.key);
    if (!keys.length) return;
    dismissed = new Set([...dismissed, ...keys]);
    void host.storeSet(STORE_DISMISSED_KEY, [...dismissed]).catch(() => undefined);
    host.toast("Hidden from the footer — it's still in the Mental panel");
    redraw();
  }

  /** Run a read-only Mental command and return its JSON `data`, or null. */
  async function readMental(tail) {
    for (const argv of cliArgvs(root, tail)) {
      try {
        const init = cwd ? { cwd, timeoutMs: HEARTBEAT_TIMEOUT_MS } : { timeoutMs: HEARTBEAT_TIMEOUT_MS };
        const r = await host.run(argv, init);
        const got = heartbeatOf(r.stdout);
        if (got && got.ok !== false && got.data) return got.data;
        if (got) return null;
      } catch {
        /* try the next launcher */
      }
    }
    return null;
  }

  /** Show a list or an entry in the pane, remembering where we came from. */
  async function go(next) {
    if (!host) return;
    if (route) nav.push(route);
    const seq = ++routeSeq;
    route = { ...next, status: "loading" };
    redraw();
    const data = next.view === "list" ? await readMental(["list", "--json", "--type", next.type]) : await readMental(["show", next.path, "--json"]);
    if (seq !== routeSeq || !route) return;
    if (!data) route = { ...route, status: "error" };
    else if (next.view === "list") route = { ...route, status: "ok", items: Array.isArray(data.items) ? data.items : [], total: data.total ?? data.items?.length ?? 0 };
    else route = { ...route, status: "ok", doc: data };
    redraw();
  }

  function goBack() {
    routeSeq += 1;
    route = nav.pop() || null;
    redraw();
  }

  function clearRoute() {
    routeSeq += 1;
    route = null;
    nav = [];
  }

  async function runDash(args) {
    const argv = dashArgv(root, args);
    if (!argv) return null;
    try {
      return await host.run(argv, cwd ? { cwd, timeoutMs: DASH_TIMEOUT_MS } : { timeoutMs: DASH_TIMEOUT_MS });
    } catch {
      return null;
    }
  }

  async function probeDash() {
    if (!root) return;
    const next = dashProbeOf(await runDash(["probe"]));
    // While a launch is warming up, "stopped" just means "not yet".
    if (dash.state === "starting" && next.state === "stopped" && nowOf() - dash.since < DASH_STARTING_MS) return;
    dash = { ...next, since: nowOf() };
  }

  /**
   * Open a running dashboard (any project's: it serves them all), or start
   * one when none runs. Where a `Link` is drawn, it opens a running one itself.
   */
  async function onDashboard() {
    if (!host) return;
    if (!root) {
      host.toast("Run `mental dashboard` in a terminal to open it");
      return;
    }
    if (dash.state === "starting") return;
    await probeDash();
    if (dash.state === "running") {
      const href = dashHrefOf(dash.url, projectId);
      const r = await runDash(["open", href]);
      if (!r || r.exitCode !== 0) host.toast(`Open ${href} in your browser`);
      redraw();
      return;
    }
    const r = await runDash(["start"]);
    if (!r || r.exitCode !== 0) {
      host.toast("Couldn't start the dashboard — run `mental dashboard` in a terminal");
      return;
    }
    dash = { state: "starting", url: "", since: nowOf() };
    host.toast("Starting the Mental dashboard — it opens in your browser");
    redraw();
    const recheck = () =>
      host.after(DASH_RECHECK_MS, async () => {
        if (hasEnded) return;
        const before = dash.state;
        await probeDash();
        if (dash.state !== before) redraw();
        if (dash.state === "starting") recheck();
      });
    recheck();
  }

  /** Stop the running dashboard (the one the port file names). */
  async function onDashboardStop() {
    if (!host || !root || dash.state !== "running") return;
    const r = await runDash(["stop"]);
    const got = r && r.exitCode === 0 ? heartbeatOf(r.stdout) : null;
    if (got?.stopped) host.toast("Dashboard stopped");
    else if (got?.reason === "unknown-pid") host.toast("That dashboard wasn't started by this Mental — stop it where it runs");
    else host.toast("Couldn't stop the dashboard");
    await probeDash();
    redraw();
  }

  /** Read Mental within `delay`, or sooner when a read is already due sooner. */
  function refreshSoon(delay = DEBOUNCE_MS) {
    if (!host || hasEnded) return;
    const at = nowOf() + delay;
    if (due && due.at <= at) return;
    due?.cancel();
    const timer = host.after(delay, () => {
      due = null;
      void refresh();
    });
    due = { at, cancel: () => timer.cancel() };
  }

  /** The person or the agent did something here. */
  function noteActivity() {
    lastActiveAt = nowOf();
  }

  function setWorking(isWorking) {
    s.working = isWorking;
    // Only the terminal band breathes; a Desktop redraw every tick would fight scrolling.
    if (isWorking && !breath && host && !isRich) {
      breath = host.every(FRAME_MS, () => {
        frame += 1;
        redraw();
      });
    } else if (!isWorking && breath) {
      breath.cancel();
      breath = null;
    }
    redraw();
  }

  function resetSession() {
    breath?.cancel();
    breath = null;
    s = newSession(nowOf());
    redraw();
  }

  async function openPane() {
    const dialog = !isFullscreen;
    const args = dialog
      ? { id: PANE_ID, title: PANE_TITLE, holdToasts: true, closeOnEscape: true, rows: 18, focus: true }
      : { id: PANE_ID, title: PANE_TITLE, holdToasts: true };
    /** @type {any} */
    let opened;
    try {
      opened = await host.open(args);
    } catch {
      return false;
    }
    if (opened && typeof opened === "object" && opened.isPlaced === false) {
      await host.close({ id: PANE_ID }).catch(() => undefined);
      return false;
    }
    isPaneOpen = true;
    rememberOpen(true);
    noteActivity();
    void refresh();
    redraw();
    return true;
  }

  async function closePane() {
    await host.close({ id: PANE_ID }).catch(() => undefined);
    isPaneOpen = false;
    clearRoute();
    rememberOpen(false);
    redraw();
  }

  function rememberOpen(isOpen) {
    if (!isRich) return;
    void host?.storeSet(STORE_OPEN_KEY, isOpen).catch(() => undefined);
  }

  /** The footer button and the band button: open the docked pane, or hide it. */
  async function togglePane() {
    if (!host) return;
    if (isPaneOpen) {
      await closePane();
      return;
    }
    isFullscreen = true;
    const ok = await openPane();
    if (!ok) host.toast("Claude couldn't place the Mental panel — widen the window and try again");
  }

  /** A fresh conversation in the same session, after `/clear` or `/resume`: new stats, same panel. */
  function restartSession() {
    beginSession();
    resetSession();
    clearRoute();
    void refresh();
  }

  function beginSession() {
    epoch += 1;
    hasEnded = inFlight = queued = false;
    noteActivity();
  }

  /** Stop every timer, and make a read that is still running change nothing when it returns. */
  function teardown() {
    epoch += 1;
    hasEnded = true;
    inFlight = queued = false;
    for (const t of [due, breath, receiptTimer]) t?.cancel();
    due = breath = receiptTimer = null;
  }

  /** Read once per draw: the surface tells us whether Svg cards are available. */
  function noteSurface(surface) {
    if (!isRich && RICH_SURFACES.includes(surface)) {
      isRich = true;
      isFullscreen = true;
      breath?.cancel();
      breath = null;
    }
  }

  async function fill(text) {
    try {
      const r = await host.fill({ text, mode: "replace" });
      if (r && r.isFilled === false) {
        host.toast(`Type: ${text}`);
        return;
      }
      if (!isFullscreen && isPaneOpen) await closePane();
      host.toast("Press Enter to send — the agent records it in Mental");
    } catch {
      host.toast(`Type: ${text}`);
    }
  }

  /**
   * Send a request to Claude as the person's own words, so the agent runs it
   * now. Falls back to filling the prompt box when the host won't submit.
   */
  async function send(text, toast) {
    try {
      await host.submit({ text, asUser: true });
      host.toast(toast);
    } catch {
      await fill(text);
    }
  }

  /** The band's "needs you": always bring the pane up, and name what is waiting. */
  async function showNeeds() {
    if (!host) return;
    clearRoute();
    let opened = isPaneOpen;
    if (!opened) {
      isFullscreen = true;
      opened = await openPane();
    }
    // The pane lists every item, so only say something when it could not open.
    const { total } = needsOf(vm);
    if (!opened && total) host.toast(`${needsLabelOf(total)} · open Mental with /mental`);
    redraw();
  }

  on("session.start", async ($, e, next) => {
    host = {
      run: (argv, init) => $.process.run(argv, init),
      after: (ms, fn) => $.clock.after(ms, fn),
      every: (ms, fn) => $.clock.every(ms, fn),
      invalidate: () => $.ui.invalidate("ui.render"),
      open: (args) => $.ui.open(args),
      close: (args) => $.ui.close(args),
      fill: (args) => $.prompt.fill(args),
      submit: (args) => $.prompt.submit(args),
      toast: (text) => $.ui.toast(text),
      storeSet: (key, value) => $.store.set(key, value),
    };
    cwd = e.cwd || "";
    root = typeof $.plugin.root === "string" ? $.plugin.root : "";
    s = newSession(nowOf());
    try {
      const v = await $.session.version();
      typography = versionAtLeast(v?.version || "", TYPOGRAPHY_SINCE);
    } catch {
      /* older build: plain text styles */
    }
    try {
      await $.command.register(COMMAND_SPEC);
    } catch {
      /* a built-in or another plugin holds /mental; the band still works */
    }
    due?.cancel();
    due = null;
    beginSession();
    void refresh();
    try {
      const got = await $.session.surfaces();
      if (Array.isArray(got)) for (const surface of got) noteSurface(surface);
    } catch {
      /* older build */
    }
    if (isRich) {
      try {
        const saved = await $.store.get(STORE_DISMISSED_KEY);
        if (Array.isArray(saved)) dismissed = new Set(saved.filter((k) => typeof k === "string"));
      } catch {
        /* no store */
      }
      try {
        if ((await $.store.get(STORE_OPEN_KEY)) === true) {
          $.clock.after(REOPEN_MS, () => void openPane().catch(() => undefined));
        }
      } catch {
        /* no store */
      }
    }
    return next(e);
  });

  on("ui.render", { component: "SessionMode" }, async ($, e, next) => {
    if (!host || !RICH_SURFACES.includes(e.surface)) return next(e);
    noteSurface(e.surface);
    const E = await $.ui.resolve(e);
    return renderFooter(
      E,
      {
        band: bandModelOf({ vm, s, now: nowOf(), dismissed, error }),
        isOpen: isPaneOpen,
        bandSeen,
        modes: Array.isArray(e.props.modes) ? e.props.modes : [],
      },
      { onToggle: safely(togglePane), onDismiss: () => dismissNeeds() },
      { rich: true, typography },
    );
  });

  on("ui.render", { component: "AbovePrompt" }, async ($, e, next) => {
    if (!host || !BAND_SURFACES.includes(e.surface) || e.props.hasSurvey) return next(e);
    noteSurface(e.surface);
    // Coerce first: an absent prop (`undefined`) must not differ from `false`,
    // or every render invalidates and the next render repeats it.
    const working = !!e.props.isWorking;
    if (working !== s.working) setWorking(working);
    if (isRich) bandSeen = true;
    const E = await $.ui.resolve(e);
    return renderBand(
      E,
      bandModelOf({ vm, s, now: nowOf(), dismissed: isRich ? dismissed : undefined, error }),
      isRich ? { onNeeds: safely(showNeeds), onDismiss: () => dismissNeeds() } : {},
      { rich: isRich, typography, columns: e.props.bodyColumns, maxRows: Math.min(2, e.props.maxRows || 2), frame },
    );
  });

  on("ui.render", { component: "ToolUse" }, async ($, e, next) => {
    if (!RICH_SURFACES.includes(e.surface)) return next(e);
    /** @type {any} */
    const props = e.props;
    // `output` is the stored result; newer builds may name it `result`.
    const model = toolCardOf({
      tool: props?.tool,
      input: props?.input,
      output: props?.result ?? props?.output,
      isRunning: !!props?.isRunning,
      isErrored: !!props?.isErrored,
      isInterrupted: !!props?.isInterrupted,
    });
    if (!model) return next(e);
    try {
      const { Box, Svg } = await $.ui.resolve(e);
      if (!Svg) return next(e);
      return toolRowDesktop({ Box, Svg }, { model, columns: e.viewport?.columns || 0 });
    } catch {
      return next(e);
    }
  });

  on("ui.render", { component: "Pane" }, async ($, e, next) => {
    if (e.requestId !== PANE_ID || !host) return next(e);
    noteSurface(e.surface);
    const E = await $.ui.resolve(e);
    rowActions = new Map();
    // Each pressable row is its own Client, so the pointer anywhere on the row
    // lights it and a click there runs its action (ui.message below).
    const client =
      isRich && E.Client && !clientFailed
        ? (key, props, onPress) => {
            rowActions.set(key, onPress);
            return E.Client({ key, module: "./lib/row-client.mjs", props, width: "100%" });
          }
        : null;
    const look = { rich: isRich, typography, columns: e.props.bodyColumns, ...(client ? { client } : {}) };
    const openItem = (path, title) =>
      safely(() => go({ view: "item", path, title, crumb: route?.view === "list" ? `Mental › ${route.type}` : "Mental" }))();
    // Desktop sends the request as a turn; the terminal fills the prompt so the person sends it.
    const ask = (text, toast) => (isRich ? safely(() => send(text, toast)) : safely(() => fill(text)));
    if (route) {
      const onAskItem = (item) => ask(`Open the Mental ${item.kind} "${item.title}" (${item.path}) and help me act on it.`, "Asking Claude about this…")();
      return renderRoute(E, route, { onBack: () => goBack(), onOpenItem: openItem, onAskItem }, look);
    }
    return renderPane(
      E,
      paneModelOf({ vm, s, now: nowOf(), error, updatedAt, brief, notice }),
      {
        onPark: ask(PARK_PROMPT, "Asking Claude to park this session…"),
        onHandoff: ask(HANDOFF_PROMPT, "Asking Claude to write the hand-off…"),
        onAskNeeds: ask(NEEDS_PROMPT, "Asking Claude what needs you…"),
        onOpenItem: openItem,
        onBrowse: (type) => safely(() => go({ view: "list", type }))(),
        onRefresh: () => {
          host.toast("Refreshing…");
          void refresh();
        },
        onTrackStart: ask(TRACK_START_PROMPT, "Asking Claude to start the clock…"),
        onTrackStop: ask(TRACK_STOP_PROMPT, "Asking Claude to stop the clock…"),
        ...(isRich ? { onDashboard: safely(onDashboard), onDashboardStop: safely(onDashboardStop), onDismiss: () => dismissNeeds() } : {}),
      },
      { ...look, now: nowOf(), dash: isRich ? { state: dash.state, href: dash.state === "running" ? dashHrefOf(dash.url, projectId) : "" } : null },
    );
  });

  on("command.run", { command: "mental" }, async ($, e, next) => {
    if (!host) return next(e);
    /** @type {string[]} */
    let surfaces = [];
    try {
      const got = await $.session.surfaces();
      if (Array.isArray(got)) surfaces = got;
    } catch {
      /* older build: treat as terminal */
    }
    // The Desktop app always docks a pane beside the transcript; `presentation`
    // describes a terminal there, so its width is not the app's.
    const inDesktop = surfaces.includes("desktop");
    for (const surface of surfaces) noteSurface(surface);
    isFullscreen = inDesktop || !!e.presentation?.isFullscreen;
    const columns = inDesktop ? 0 : Number(e.presentation?.columns) || 0;
    if (isPaneOpen) {
      await closePane();
      return isFullscreen && !inDesktop ? { text: "Mental panel hidden" } : {};
    }
    if (isFullscreen && columns && columns < DOCK_MIN_COLUMNS) {
      return { text: `Widen the terminal to ${DOCK_MIN_COLUMNS}+ columns to dock the Mental panel` };
    }
    const ok = await openPane();
    if (!ok) {
      return {
        text: inDesktop
          ? "Claude couldn't place the Mental panel — widen the window and try /mental again"
          : `Widen the terminal to ${DOCK_MIN_COLUMNS}+ columns to dock the Mental panel`,
      };
    }
    return isFullscreen && !inDesktop ? { text: "Mental panel shown" } : {};
  }).catch(($, e, next) => (next.called ? undefined : { text: "The Mental panel hit an error — try /mental again" }));

  on("ui.message", ($, e, next) => {
    const run = rowActions.get(e.element);
    if (!run || !e.data || /** @type {any} */ (e.data).press !== true) return next(e);
    run();
    return {};
  });

  // The row Client is the only one this mod draws, so a fault is always it:
  // fall back to native rows. The host runs the render hook again after this.
  on("ui.fault", ($, e, next) => {
    clientFailed = true;
    return next(e);
  });

  on("ui.close", { id: PANE_ID }, async ($, e, next) => {
    const r = await next(e);
    if (!r || r.deny === undefined) {
      isPaneOpen = false;
      rememberOpen(false);
      redraw();
    }
    return r;
  }).catch(($, e, next) => next(e));

  // Subagent turns carry `agentId`; counting them would end "working" while the
  // main turn is still running and inflate the session's turn count.
  on("turn.start", ($, e, next) => {
    if (e.agentId) return next(e);
    // Not every way to leave a conversation is documented. A turn proves the session goes on.
    if (hasEnded) beginSession();
    noteActivity();
    if (nowOf() - (updatedAt ?? 0) > PACE[0].closed) refreshSoon(TURN_REFRESH_MS);
    setWorking(true);
    return next(e);
  });

  on("turn.complete", async ($, e, next) => {
    const r = await next(e);
    if (e.agentId) return r;
    noteTurnComplete(s);
    noteActivity();
    setWorking(false);
    refreshSoon();
    return r;
  });

  on("session.measure", ($, e, next) => {
    noteContext(s, e.context);
    redraw();
    return next(e);
  });

  on("session.compact", async ($, e, next) => {
    s.compacting = true;
    redraw();
    try {
      return await next(e);
    } finally {
      s.compacting = false;
      redraw();
    }
  }).catch(($, e, next) => next(e));

  on("tool.call", async ($, e, next) => {
    const r = await next(e);
    try {
      /** @type {any} */
      const call = e;
      if (EDIT_TOOLS.has(call.tool) && !r?.deny && !r?.isError) {
        noteEdit(s, String(call.file_path || call.notebook_path || ""));
        redraw();
      }
      const command = mentalCommandOf({ tool: call.tool, command: call.command });
      if (command && isWriteCommand(command) && !r?.deny) {
        const receipt = receiptOf(command, r, nowOf());
        if (receipt) {
          noteReceipt(s, receipt);
          if (command === "park" || command === "handoff" || command === "journal") {
            s.edits = 0;
            s.files = new Map();
          }
          receiptTimer?.cancel();
          receiptTimer = $.clock.after(RECEIPT_MS + 50, () => {
            receiptTimer = null;
            redraw();
          });
        }
        refreshSoon(1500);
        redraw();
      }
    } catch {
      /* never break a tool call over the panel */
    }
    return r;
  }).catch(($, e, next) => next(e));

  // `/clear` and `/resume` end the conversation, not the session: `session.start` does not fire
  // again, so the panel goes on. Any other end stops it until a turn starts.
  on("session.end", ($, e, next) => {
    if (e.reason === "clear" || e.reason === "resume") restartSession();
    else teardown();
    return next(e);
  });
};

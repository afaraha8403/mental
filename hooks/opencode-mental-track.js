// Mental Track activity plugin for OpenCode. `mental hooks on` writes this file while Track is on,
// and `mental hooks off` or `mental option track off` removes it. Do not edit: it is overwritten.
//
// OpenCode has no hook files, so this plugin watches the session event stream and starts
// `mental hooks activity opencode <source>` for each event, without waiting for it. Mental only adds
// the event to a Track clock that is already running; it never starts or stops one.
import { spawn } from "node:child_process";

const COMMAND = "__MENTAL_COMMAND__";
// Mental drops a tool event within 20 seconds of the last event anyway; skipping it here saves a process.
const TOOL_THROTTLE_MS = 20_000;
const ENDS = new Set(["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"]);

export default {
  id: "mental-track",
  async setup(ctx) {
    const fallbackDir = ctx.location?.directory ?? null;
    /** Child sessions are subagents: their turns are agent time, never the person's. */
    const children = new Set();
    /** One OpenCode service can serve several projects, so remember each session's directory. */
    const dirs = new Map();
    let lastTool = 0;

    const ping = (source, sessionID, agentId) => {
      try {
        const child = spawn(COMMAND, ["hooks", "activity", "opencode", source], {
          stdio: ["pipe", "ignore", "ignore"],
          detached: true,
          shell: process.platform === "win32",
          windowsHide: true,
        });
        child.on("error", () => {});
        child.stdin.on("error", () => {});
        child.stdin.end(JSON.stringify({ cwd: dirs.get(sessionID) ?? fallbackDir, agent_id: agentId ?? null }));
        child.unref();
      } catch {
        // A missing `mental` must never break OpenCode.
      }
    };

    const controller = new AbortController();
    (async () => {
      try {
        for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
          const data = event?.data ?? {};
          const sid = data.sessionID;
          const dir = event?.location?.directory ?? data.location?.directory;
          if (sid && dir) dirs.set(sid, dir);
          const child = children.has(sid);
          if (event?.type === "session.created") {
            if (data.parentID) children.add(sid);
          } else if (event?.type === "session.inbox.enqueued") {
            // A `user` item is a typed prompt; anything else (a `synthetic` background result) is the agent.
            if (!child) ping(data.item?.type === "user" ? "prompt" : "notify", sid);
          } else if (event?.type === "session.execution.started") {
            if (child) ping("subagent_start", sid, sid);
          } else if (ENDS.has(event?.type)) {
            ping(child ? "subagent_end" : "stop", sid, child ? sid : null);
          } else if (event?.type === "session.tool.success" || event?.type === "session.tool.failed") {
            const now = Date.now();
            if (now - lastTool >= TOOL_THROTTLE_MS) {
              lastTool = now;
              ping("tool", sid, child ? sid : null);
            }
          }
        }
      } catch {
        // The stream ends when OpenCode unloads the plugin.
      }
    })();
    return () => controller.abort();
  },
};

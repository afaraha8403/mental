# Copilot extensions: tools, hooks, canvases

Verified against the Copilot SDK docs shipped with the desktop app. Re-read `extensions_manage { operation: "guide" }` before relying on any detail here; the API is young.

## Process model

- The CLI forks each extension as a Node.js process and speaks JSON-RPC over stdio.
- Lifecycle: loaded at session start, reloaded on `/clear` or when the foreground session is replaced, stopped on CLI exit (SIGTERM, then SIGKILL after 5 seconds).
- `extensions_reload` re-reads everything from disk after you edit.
- `extensions_manage list` shows loaded extensions and a log file path. `inspect` returns details plus a log tail; use it first when something is `failed`.

## Tools

```js
import { joinSession } from "@github/copilot-sdk/extension";

await joinSession({
  tools: [
    {
      name: "acme_lookup",
      description: "Look up an Acme record by id.",
      parameters: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
      },
      handler: async (args, invocation) => `record ${args.id}`,
    },
  ],
});
```

- `parameters` is JSON Schema.
- A handler returns a string, or `{ textResultForLlm, resultType }` where `resultType` is `success`, `failure`, `rejected` or `denied`.
- Prefix tool names with your extension name (`acme_*`) so they cannot collide with another extension.

## Hooks

Passed to `joinSession({ hooks })`. Examples: `onUserPromptSubmitted`, `onPreToolUse`, `onPostToolUse`. `agent-author.md` lists the full set. `onPreToolUse` can allow or deny a call, which is the right place for guardrails.

## Hook files

Sources: `https://docs.github.com/en/copilot/reference/hooks-reference`, `https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/use-hooks`, `https://code.visualstudio.com/docs/agent-customization/hooks`. Checked 2026-12-16.

These are JSON files of shell commands, separate from `joinSession({ hooks })`.

### Where they load

Copilot CLI loads policy, then user, then project, then plugin hooks, and runs every entry from every source:

| Source | Path |
| --- | --- |
| Policy | JSON files in the platform policy folder (cannot be turned off by `disableAllHooks`) |
| Repo files | `.github/hooks/*.json` at the repo root |
| User files | `~/.copilot/hooks/*.json`, `%USERPROFILE%\.copilot\hooks\` on Windows, or `$COPILOT_HOME/hooks/` |
| Repo inline | `hooks` in `.github/copilot/settings.json`, `.github/copilot/settings.local.json`, and the cross-tool `.claude/settings.json` and `.claude/settings.local.json` |
| User inline | `hooks` in `~/.copilot/settings.json` (not `config.json`) |
| Plugins | the plugin's `hooks.json` or `hooks/hooks.json` |

- The CLI loads hook changes when it starts.
- Copilot in the cloud reads only `.github/hooks/*.json` from the cloned repo. It honors `bash` (or `command`) and ignores `powershell`.
- VS Code, the GitHub Copilot app and Copilot CLI share this harness and format. In VS Code, repo hooks need a trusted folder. `chat.useHooks: false` in User settings turns off repo and custom-agent hooks only; user, policy and plugin hooks still run.

### Entry shape

```json
{
  "version": 1,
  "hooks": {
    "preToolUse": [
      { "type": "command", "bash": "./scripts/guard.sh", "powershell": "./scripts/guard.ps1", "cwd": ".", "env": { "LOG_LEVEL": "INFO" }, "timeoutSec": 30 }
    ]
  }
}
```

- Default `timeoutSec` is 30. The CLI also accepts `exec` and `args` (no shell), HTTP hooks (`url`) and prompt hooks.
- `"disableAllHooks": true` in a file skips that file's hooks.

### Events

`sessionStart`, `sessionEnd`, `userPromptSubmitted`, `userPromptTransformed`, `preToolUse`, `postToolUse`, `postToolUseFailure`, `agentStop`, `subagentStart`, `subagentStop`, `errorOccurred`, `preCompact`. CLI only: `notification`, `permissionRequest`. Under the cloud agent, `preCompact` fires only with `trigger: "auto"`, and a `preToolUse` `"ask"` counts as `"deny"`.

### Payload

- camelCase event names give camelCase input: `sessionId`, `timestamp` (Unix milliseconds), `cwd`, plus event fields (`preToolUse` has `toolName` and `toolArgs`).
- Hooks that fire inside a subagent add `agentId`, `agentType` and `parentAgentId`.
- PascalCase event names (`PreToolUse`) select the VS Code compatible payload with snake_case fields.

### Blocking and failure

- `preToolUse` output: `permissionDecision` (`allow`, `deny`, `ask`) and `permissionDecisionReason` (required for `deny`).
- `preToolUse` command hooks fail closed: exit `2`, a crash or any other non-zero exit denies the tool call, even if stdout says `allow`.
- Timeouts fail open for every event, `preToolUse` and policy hooks included.
- `permissionRequest` (CLI only): exit `2` denies.
- Other events: a non-zero exit is logged and the run continues.

## Canvases

| Piece | Notes |
| --- | --- |
| `id` | Stable canvas type id. The agent passes it to `open_canvas`. |
| `inputSchema` | Optional JSON Schema for `open_canvas` input. |
| `actions[]` | `{ name, description, inputSchema?, handler(ctx) }`. The agent calls them with `invoke_canvas_action`. |
| `open(ctx)` | Returns `{ title, url }`. `ctx.instanceId` identifies the panel; reopening the same id should reuse state. |
| `onClose(ctx)` | Tear down servers, watchers and timers for that instance. |

Agent-side tools: `open_canvas({ canvasId, instanceId, input })`, `invoke_canvas_action({ instanceId, actionName, input })`, `list_canvas_capabilities({ canvasId })`. Built-in canvas types are `browser`, `editor` and `terminal`. Your own appear alongside them.

Live-verified on 2026-10-08 in the Copilot desktop app: a session-scope scaffold (`extensions_manage scaffold`, `kind: canvas`, `location: session`) plus `extensions_reload` registered the canvas. `open_canvas` returned `{ instanceId, extensionId: "session:<name>", extensionName, canvasId, title, url }` with a `127.0.0.1` URL; `invoke_canvas_action` returned the handler's object under `result`; the URL served the HTML. The host also reported canvas support through `list_canvas_capabilities` (built-ins `browser`, `editor`, `terminal`). The API is still `@experimental`, so re-run this probe after app updates.

Hosting pattern from the scaffold: one `http.createServer` per instance, `listen(0, "127.0.0.1")`, return its URL. Keep canvases free of external network requests so they work offline and leak nothing.

## Debugging

1. `extensions_manage inspect` shows the log tail.
2. A tool-name collision means the second extension fails to load; rename.
3. If `joinSession` rejects, check whether an env-var request was denied.
4. Any stdout write corrupts the JSON-RPC channel. Search for `console.log`.
5. Nothing happens after an edit: you forgot `extensions_reload`.

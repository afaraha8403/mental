# Cursor plugins reference

Sources: `https://docs.grok.com/build/agents-window/plugins`, `https://docs.grok.com/build/agents-window/reference/plugins`, `https://docs.grok.com/build/agents-window/hooks`, `https://docs.grok.com/build/agents-window/reference/third-party-hooks`, template `https://github.com/cursor/plugin-template`. Marketplace security: `https://docs.grok.com/build/agents-window/help/security-and-privacy/marketplace-security.md`. The old `cursor.com/docs/...` and `cursor.com/help/...` URLs redirect (308) to these. The pages say "Grok Build"; paths and names keep `cursor`.

## Manifest (`.cursor-plugin/plugin.json`)

Only `name` is required: lowercase kebab-case, alphanumerics, hyphens and periods.

Optional: `description`, `version`, `author` (`name`, `email`), `homepage`, `repository`, `license`, `keywords`, `logo`, `rules`, `agents`, `skills`, `commands`, `hooks`, `mcpServers`, `variables`.

```jsonc
{
  "name": "acme-tools",
  "version": "1.0.0",
  "description": "Acme workflows for Cursor.",
  "author": { "name": "Acme" },
  "license": "MIT",
  "logo": "assets/logo.png"
}
```

## Discovery

| Component | Default | Notes |
| --- | --- | --- |
| Skills | `skills/` | Each subfolder has a `SKILL.md` |
| Rules | `rules/` | `.mdc` files |
| Agents | `agents/` | |
| Commands | `commands/` | |
| Hooks | `hooks/hooks.json` | Same events as `hooks.json`; see [Hooks](#hooks) |
| MCP | `mcp.json` | Use `${CURSOR_PLUGIN_ROOT}` (`${CLAUDE_PLUGIN_ROOT}` also expands); `${PLUGIN_ROOT}` and `${PLUGIN_DATA}` are not expanded |

A manifest path **replaces** the default folder for that component.

## Hooks

Source: `https://docs.grok.com/build/agents-window/hooks` (checked 2026-12-16).

### Files and order

- Shape: `{ "version": 1, "hooks": { "<event>": [{ "command": "...", "matcher": "..." }] } }`.
- Project: `<project>/.cursor/hooks.json`. Commands run from the project root, so use `.cursor/hooks/x.sh`.
- User: `~/.cursor/hooks.json`. Commands run from `~/.cursor/`, so `./hooks/x.sh` works.
- Enterprise: `/etc/cursor/hooks.json` (Linux/WSL), `/Library/Application Support/Cursor/hooks.json` (macOS), `C:\ProgramData\Cursor\hooks.json` (Windows). Team hooks come from the web dashboard.
- Plugin: `hooks/hooks.json`; commands run from `CURSOR_PLUGIN_ROOT` (`stop` and `subagentStop` run from the workspace root).
- All matching hooks from every source run. On merge, `deny` beats `ask`, and `ask` beats `allow`.
- Cursor watches the files and reloads them on save.
- Cloud agents run project `.cursor/hooks.json` but not `~/.cursor/hooks.json`.

### Events

- Agent: `sessionStart`, `sessionEnd`, `preToolUse`, `postToolUse`, `postToolUseFailure`, `subagentStart`, `subagentStop`, `beforeShellExecution`, `afterShellExecution`, `beforeMCPExecution`, `afterMCPExecution`, `beforeReadFile`, `afterFileEdit`, `beforeSubmitPrompt`, `preCompact`, `stop`, `afterAgentResponse`, `afterAgentThought`.
- Tab: `beforeTabFileRead`, `afterTabFileEdit`.
- App lifecycle: `workspaceOpen` (outside any agent session; can return `pluginPaths`).

### Input and environment

- Every payload has `conversation_id`, `generation_id`, `model`, `hook_event_name`, `cursor_version`, `workspace_roots`, `user_email`, `transcript_path`. `workspaceOpen` omits the session fields.
- Env vars: `CURSOR_PROJECT_DIR`, `CURSOR_VERSION`, `CLAUDE_PROJECT_DIR` (always); `CURSOR_USER_EMAIL`, `CURSOR_TRANSCRIPT_PATH`, `CURSOR_CODE_REMOTE`, `CURSOR_PLUGIN_ROOT` when they apply.

### Failure

- Exit `2` blocks the action. Other non-zero exits, crashes and timeouts fail open, unless the hook sets `failClosed: true`.
- For permission hooks, invalid JSON or output that does not match the schema blocks the action.

### Claude Code hooks (third-party import)

Source: `https://docs.grok.com/build/agents-window/reference/third-party-hooks`.

- On by default: Settings, Agents, Third-Party Imports, "Include Third-Party Plugins, Skills, and Other Configs".
- Read from `.claude/settings.local.json`, `.claude/settings.json` and `~/.claude/settings.json`, at lower merge priority than enterprise, team, project and user Cursor hooks.
- Name map: `PreToolUse`→`preToolUse`, `PostToolUse`→`postToolUse`, `UserPromptSubmit`→`beforeSubmitPrompt`, `Stop`→`stop`, `SubagentStop`→`subagentStop`, `SessionStart`→`sessionStart`, `SessionEnd`→`sessionEnd`, `PreCompact`→`preCompact`. `Notification` and `PermissionRequest` are not supported.
- Tool names map too (`Bash`→`Shell`, `Edit`→`Write`); `Glob` has no match.
- Consequence: a tool that installs the same hook in Claude Code settings and in `hooks.json` fires twice in Cursor.

### Other surface

The Terminal UI uses a different hook system: `*.json` files under `.grok/hooks/` and `~/.grok/hooks/`, PascalCase events, and `/hooks-trust` for project hooks. A hook for one surface does not run on the other as-is.

## Variables

A JSON Schema of variable names the user fills in. Never embed values.

## Agent Plugins (portable)

Root `plugin.json` with `$schema` `https://agent-plugins.org/schemas/1.0.0/plugin.schema.json`. Skills and MCP only. Rules, hooks and logo are not portable v1 components, so Cursor-specific extras go in `.cursor-plugin/plugin.json`.

## Multi-plugin repos

`.cursor-plugin/marketplace.json` lists several plugins in one repository.

## Local testing

1. Put or symlink the plugin at `~/.cursor/plugins/local/<name>`.
2. Restart Cursor, or run Developer: Reload Window.
3. If it does not load: enterprise may disable local imports ("Allow Local Plugin Imports"), or a marketplace plugin with the same name is taking precedence.

## Team marketplaces

Teams get 1, Enterprise unlimited. Dashboard, Plugins and MCPs, Add Marketplace, Import from Repo (GitHub, GitLab, Bitbucket, Azure DevOps). Settings: Auto Refresh (needs the Cursor GitHub App; re-indexes at most every 10 minutes), Marketplace Access, install modes (Default Off, Default On, Required), Allow Members to Publish. A personal skill can be published to the team from Customize, Skills, Publish.

## Public marketplace

- Submit at `https://cursor.com/marketplace/publish`.
- Manual review of every plugin and every update.
- Must be open source; distributed as Git repos.
- Community directory: `cursor.directory` (separate, not the official store).
- The CLI has no marketplace install (plugin directory flag only).

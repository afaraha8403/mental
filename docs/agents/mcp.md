# Connect through MCP

Use Mental's MCP server only for apps that cannot run shell commands. Agents that have a shell work better through the `mental` CLI with Mental's skill and rule.

## Turn MCP on or off

Turn MCP on globally for the hosts Mental configures automatically:

```bash
mental option mcp on
```

```text
option mcp on (all)
```

To turn it off and remove Mental's entries from those host files, run:

```bash
mental option mcp off
```

`mental install --mcp` enables MCP and runs a full install. `mental option mcp` applies to your user account across projects and rejects `--this`.

| App | Config file updated | Condition |
| --- | --- | --- |
| Cursor | `~/.cursor/mcp.json` | Always |
| Claude Code | `~/.claude.json` and each profile `.claude.json` | Always |
| Codex | `~/.codex/config.toml` | When `~/.codex` exists (`[mcp_servers.mental]`) |
| T3 Code | `~/.t3/userdata/settings.json` or `$T3CODE_HOME/userdata/settings.json` | When `userdata` exists and the file is absent or contains a JSON object |

## Add Mental by hand in other apps

For other clients, add a stdio MCP server that runs `mental serve`. These examples use the `mcpServers` format. Use your client's settings format if it differs.

<!-- tabs -->

**macOS and Linux**

```json
{
  "mcpServers": {
    "mental": {
      "command": "mental",
      "args": ["serve"]
    }
  }
}
```

**Windows**

```json
{
  "mcpServers": {
    "mental": {
      "command": "cmd",
      "args": ["/c", "mental", "serve"]
    }
  }
}
```

<!-- /tabs -->

## Check that the server responds

1. Run `mental serve` in a terminal, then press `Ctrl+C` to stop it.
2. Restart your MCP client and list Mental's tools. You should see 18 tools.

`mental serve` opens no network port, skips first-run setup, and waits for one JSON-RPC message per line on stdio. Mental supports MCP protocol versions `2025-11-25`, `2025-06-18`, `2025-03-26`, and `2024-11-05`. It exposes tools only, with no resources or prompts.

## The 18 MCP tools

Each tool wraps the matching CLI handler and returns the same JSON shape as `--json` (see [JSON and exit codes](../json.md)). Failed calls set `isError: true`.

Record tools accept `ref` and `no_redact`. Use `via` on `park`, `journal`, `handoff`, `attention`, `decide` and `track`, not `note`. New [decisions](../glossary.md#decision) require `body`. New [attention items](../glossary.md#attention-item) require `kind`. Both also require `title` and `tag`, as do new [notes](../glossary.md#note). Use 1 to 3 tag slugs (2 to 32 characters from `a-z`, `0-9`, `_`, or `-`).

| Tool | Purpose | Key inputs |
| --- | --- | --- |
| `heartbeat` | Current project state | `fields`, `passive` |
| `brief` | Handoff packet for a new chat | `hops`, `find`, `since`, `no_rank` |
| `status` | Project summary plus notes, refreshes status cache | None |
| `where` | Active bundle root, ID, and mode | None |
| `pulse` | One-row summary of all bound projects | None |
| `search` | Full-text search across records | `q` (required, string or array of strings), `type`, `status`, `kind`, `tag`, `any`, `project`, `all_projects` |
| `list` | List records with filters | `type`, `status`, `kind`, `tag`, `project`, `all_projects` |
| `show` | Read one record file by path | `path` (required) |
| `why` | Find records by path, commit or line | `target` (required) |
| `park` | Save your place mid-task | `resume` (required), `title`, `body`, `attention`, `kind`, `billable` |
| `journal` | Append one journal hop | `title` and `resume` (required), `body`, `against`, `billable` |
| `handoff` | Journal hop plus heartbeat | `title` and `resume` (required), `body`, `against`, `share`, `billable` |
| `attention` | Create, update, resolve, or move a loose end | `title` or `path`, `kind`, `status`, `tag`, `body`, `move_to`, `against` |
| `decide` | Create or update a decision | `title` or `path`, `body`, `status`, `tag`, `project` |
| `note` | Create a durable note | `title` and `tag` (required), `body`, `project` |
| `move` | Move a record to another project | `path` and `to` (required) |
| `option` | Read settings or toggle `hooks`, `mcp` or `track` | `feature`, `action`, `all`, `this` |
| `track` | Run [Track](../track.md) actions (`glance`, `start`, `stop`, `focus`, `discard`, `amend`, `report`, `export`) | `sub`, `id`, `task`, `new`, `billable`, `out`, `external` |

`heartbeat`, `brief`, `where`, `search`, `list`, `show`, and `why` carry read-only tool hints. `track` and `move` carry destructive hints.

## Limits and common errors

### The working folder picks the project

The server resolves the Mental project from the folder where your client launches `mental serve`. It never follows your open file or chat tab. If an app starts `mental serve` in your home folder, Mental reads your personal store instead of `acme/shop`.

### Commands without MCP tools

There is no MCP tool for `doctor`, `install`, `uninstall`, `focus`, `team`, `sync`, `login`, `supersede`, `obsolete`, `backup`, `restore`, or `dashboard`. Calling an unknown tool name returns JSON-RPC error `-32602`.

An MCP-only client also receives no Mental skill or always-on rule automatically.

### Terminal-only safeguards

- `track` rejects `started` over MCP so an agent cannot backfill a clock's start time.
- `option` refuses [decision-model](../glossary.md#decision-model) API keys (`decide`). Set those in a terminal.

### Invalid JSON in a host file

If a Cursor or Claude Code config file contains invalid JSON, `mental option mcp on` prints `Could not parse <file>` and exits with code 1. Mental skips an invalid T3 Code file instead. The `mcp` option stays on, so fix the file and run `mental option mcp on` again.

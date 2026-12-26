# Codex and ChatGPT desktop

Mental adds a rule block to `~/.codex/AGENTS.md` and installs the shared skill. MCP setup in `~/.codex/config.toml` is optional.

## Set up

Automatic setup adds a managed Mental block to `~/.codex/AGENTS.md` and installs the shared skill at `~/.agents/skills/mental/`.

If you use Codex in an environment that cannot run shell commands, turn on MCP:

```bash
mental option mcp on
```

Mental updates the `[mcp_servers.mental]` table in `~/.codex/config.toml`. This command also registers Mental in [other supported apps](mcp.md).

## Check that it works

1. Run `mental doctor` and check that `rule-codex` passes.
2. Open a new Codex session in `acme/shop` and ask `Where did I leave off?`.

## What you see

By default, Codex loads the Mental block from `~/.codex/AGENTS.md` at session start. The skill asks it to end turns that use Mental with a receipt.

If `~/.codex/AGENTS.override.md` exists, `mental doctor` prints a warning. Codex uses a nonempty override instead of `AGENTS.md`. Copy Mental's managed block into the override by hand if you use one.

## What to say to the agent

- `Where did I leave off?` reads the latest [heartbeat](../glossary.md#heartbeat) for `acme/shop`.
- `Log an attention item: Ask Ben who owns the refund webhook.` saves an [attention item](../glossary.md#attention-item).
- `Hand off.` records finished work and the next [resume](../glossary.md#resume) step.

## Turn off or remove

Run `mental uninstall` to remove the managed block from `~/.codex/AGENTS.md`, the shared skill, and `[mcp_servers.mental]` from `~/.codex/config.toml`.

If you copied the managed block into `~/.codex/AGENTS.override.md`, delete that block by hand.

## Limits

Codex has no Mental panel and no Mental [hooks](hooks.md).

Without activity hooks, [Track](../track.md) cannot measure [active time](../glossary.md#active-time) in Codex alone. [Billable time](../glossary.md#billable) defaults to [wall time](../glossary.md#wall-time).

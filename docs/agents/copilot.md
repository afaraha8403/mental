# GitHub Copilot

GitHub Copilot CLI reads Mental's shared skill and supports [Track](../track.md) activity hooks. VS Code receives no Mental-specific setup files.

## Set up

Automatic setup installs the shared skill at `~/.agents/skills/mental/`.

To add a repository copy at `.github/skills/mental/`, run this command in the repository root. It also writes `.cursor/rules/mental.mdc`.

```bash
mental install --project
```

To record Track activity in Copilot CLI, run `mental option track on` and `mental hooks on` in a bound project. Mental writes `~/.copilot/hooks/mental-track.json` (or under `$COPILOT_HOME`) when that Copilot config folder exists.

## Check that it works

1. Run `mental doctor`.
2. Open a new Copilot chat in `acme/shop`, tell the agent to use Mental, and ask `Where did I leave off?`.

If `copilot plugin list --json` reports an enabled Mental plugin with a version within 2 seconds, doctor also checks `copilot-plugin`.

## What you see

Copilot runs `mental` commands in the shell and ends turns with the Mental receipt.

## What to say to the agent

- `Use Mental. Where did I leave off?` loads the current [heartbeat](../glossary.md#heartbeat) for `acme/shop`.
- `Note in Mental: The payment sandbox needs TLS 1.2.` saves a durable [note](../glossary.md#note).
- `Hand off in Mental.` records finished work and the [resume](../glossary.md#resume) step.

## Turn off or remove

If you use the Copilot CLI plugin and upgrade `@balacode/mental` through npm, update the plugin separately:

```bash
copilot plugin marketplace update
copilot plugin update mental
```

Run `mental uninstall` to remove the shared skill and `~/.copilot/hooks/mental-track.json`. Remove any Copilot plugin inside Copilot CLI.

## Limits

Mental writes no always-on rule for Copilot, so tell Copilot to use Mental at the start of a chat.

Copilot gets no session-start hook, no automatic MCP setup, and no panel. Because the shared skill uses `--via <host>`, the agent fills in `copilot` itself.

Mental writes no files, hooks, or MCP entries for VS Code, and `mental doctor` has no VS Code check. To connect VS Code without a shell, add the [MCP server](mcp.md) by hand.

# Cursor

Cursor receives Mental's skill and an always-on rule. Hooks, MCP, a repository rule for Cloud and CLI agents, and the sidebar extension are optional.

## Set up

Setup installs the skill at `~/.cursor/skills/mental/` and the global rule at `~/.cursor/rules/mental.mdc` unless the plugin supplies the rule.

For Cursor Cloud or the Cursor CLI, run this command in the repository root. It also writes `.github/skills/mental/`.

```bash
mental install --project
```

To turn on session-start or [Track](../track.md) hooks, run `mental hooks on`. To add Mental's sidebar view, install the packaged `.vsix` file through Command Palette and **Extensions: Install from VSIX**. The `.vsix` extension is not bundled in the npm package.

## Check that it works

1. Run `mental doctor` and check that `rule-cursor-global` passes.
2. Open a new chat in `acme/shop` and ask `Where did I leave off?`.

A warning on `rule-cursor-project` is normal when you keep the rule out of git.

## What you see

With the sidebar extension installed, the Mental icon in the activity bar shows the [dashboard](../dashboard.md) **Today** page for the first workspace folder. When no dashboard runs, the extension starts `mental dashboard --no-open --idle-exit 30` and waits up to 12 seconds.

The status bar counts open [attention items](../glossary.md#attention-item) plus open and deferred [decisions](../glossary.md#decision). It shows a check mark when clear, or a circle when the folder has no Mental project or the heartbeat fails. The status refreshes every 60 seconds and when the window regains focus.

Clicking **Park** or **Hand off** copies a prompt to your clipboard and opens a new chat so you can paste and send it. Set `mental.cliPath` in Cursor settings if `mental` is not on `PATH`.

## What to say to the agent

- `Where did I leave off?` reads the latest [handoff](../glossary.md#handoff) and open items for `acme/shop`.
- `Record a decision: Use idempotency keys for payments.` writes a new decision.
- `Hand off.` records finished work and the next [resume](../glossary.md#resume) line.

## Turn off or remove

Run `mental uninstall` to remove Mental's skill, global rule, hooks, and `~/.cursor/mcp.json` entry. Uninstall the Cursor plugin or `.vsix` extension inside Cursor's Extensions panel.

## Limits

The sidebar extension only reads Mental and cannot send chat messages on its own.

If you install Mental's Cursor plugin, the next `mental install` or `mental doctor --fix` removes `~/.cursor/rules/mental.mdc` so Cursor does not load the rule twice.

Cursor hooks skip subagent-start events on purpose because invalid output there blocks subagents. Mental also keeps imported Claude Code hooks silent inside Cursor so [hooks](hooks.md) never count events twice.

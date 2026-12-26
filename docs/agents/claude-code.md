# Claude Code and Claude Desktop

Claude Code receives Mental's skill and an always-on rule. Hooks, MCP and the `/mental` panel are optional in the terminal and Claude Desktop's Code tab.

## Set up

Automatic setup writes the skill, `~/.claude/rules/mental.md`, and a managed block in `~/.claude/CLAUDE.md`. It also updates extra profiles under `CLAUDE_CONFIG_DIR`, `~/.claude-profiles/`, and `~/.claude-*`. Pass `--claude-dir <path>` to `mental install` for another folder.

To add the optional `/mental` panel (needs Claude Code 2.1.287 or newer), install the plugin and restart Claude Code:

```bash
claude plugin marketplace add afaraha8403/mental
claude plugin install mental@mental
```

Inside a running session, replace `claude plugin` with `/plugin`. To add session-start or [Track](../track.md) hooks, run `mental hooks on` (see [Hooks](hooks.md)).

## Check that it works

1. Run `mental doctor` and check `rule-claude-md` and `rule-claude-rules`.
2. Open a new chat in `acme/shop` and ask `Where did I leave off?`.
3. With the plugin installed, type `/mental` to open the panel.

When `claude plugin list --json` reports an enabled Mental plugin with a version, `mental doctor` checks `claude-plugin` and `claude-panel`. In Claude Desktop's Code tab, run `/status` to check its bundled version because `mental doctor` checks `claude` on `PATH`.

## What you see

`/mental` opens and closes one scrolling page with no tabs. From top to bottom, it shows:

- **Pick up here:** your next step, with **Park** (`p`) and **Hand off** (`h`).
- **Needs you:** open items that wait for you.
- **This session:** how many files the chat edited, without their names.
- **Time:** only when Track is on.
- **Read in Mental:** your records (`b` to return), and **Refresh** (`r`).

| Surface | Placement | Park and Hand off | Extras |
| --- | --- | --- | --- |
| Terminal | 18-row dialog, or side dock at 110+ columns | Fills input box, then press Enter | Prompt band (up to 2 rows) |
| Desktop Code tab | Docked beside chat, reopens next session | Sends message at once | Footer **Mental** button, [The local dashboard](../dashboard.md), command cards, **Ask Claude about this** |

On Desktop, **Hide from band** hides an item only from the footer and band, leaving the record intact in Mental. The panel refreshes in the background with `mental heartbeat --json --passive`, so it never touches a running Track clock.

## What to say to the agent

- `Where did I leave off?` reads the [heartbeat](../glossary.md#heartbeat) and open items for `acme/shop`.
- `Park this, I need to check the refund webhook.` saves your [resume](../glossary.md#resume) step.
- `Hand off.` records finished work and the next step.

## Turn off or remove

Update the plugin separately after an npm upgrade, then restart Claude Code:

```bash
claude plugin marketplace update mental
claude plugin update mental@mental
```

To remove Mental files, run `mental uninstall`. To remove the panel plugin, run `claude plugin uninstall mental@mental`.

## Limits

The plugin never installs the `mental` CLI or starts MCP. Its panel runs the CLI bundled inside the plugin, so an older plugin copy shows older behavior until you update it.

Claude Desktop's **Chat** tab has no skill, rule, panel, or MCP auto-setup. Connect it by adding the [MCP server](mcp.md) by hand.

# OpenCode, Antigravity and other agents

Mental installs skills for OpenCode, Antigravity, Windsurf, Cline and other agents that read shared skill folders.

## Set up

Automatic setup installs the Mental skill into `~/.config/opencode/skills/mental/`, `~/.gemini/config/skills/mental/`, and `~/.agents/skills/mental/`.

Mental loads its Claude Code rule once in `~/.claude/rules/mental.md` (not `~/.claude/CLAUDE.md`). To give OpenCode its own always-on rule block with `--via opencode`, create `~/.config/opencode/AGENTS.md` and run:

```bash
mental install
```

To record [Track](../track.md) activity events, run `mental option track on` in a bound project, then `mental hooks on`. Mental checks for `~/.local/share/opencode`, `~/.config/opencode/opencode.json` or `~/.config/opencode/opencode.jsonc` before writing `~/.config/opencode/plugins/mental-track.js`. For Antigravity, it adds `mental-track` to `~/.gemini/config/hooks.json` if that file, `~/.gemini/antigravity` or `~/.gemini/antigravity-cli` exists.

## Check that it works

1. Run `mental doctor` and check `rule-opencode`.
2. Open a new chat in `acme/shop` and ask `Where did I leave off?`.

Run `mental doctor --json` to inspect `data.hosts` for detected `opencode`, `antigravity`, `windsurf`, and `cline` folders.

## What you see

Without `~/.config/opencode/AGENTS.md`, `mental doctor` notes on `rule-opencode` that OpenCode needs its own `AGENTS.md` file to load Mental's always-on rule.

With `OPENCODE_DISABLE_CLAUDE_CODE=1` or `OPENCODE_DISABLE_CLAUDE_CODE_PROMPT=1` and no `~/.config/opencode/AGENTS.md`, `mental doctor` warns that the fallback is off.

Antigravity, Windsurf, and Cline read their skill folders when prompted and end turns with the Mental receipt.

## What to say to the agent

- `Use Mental. Where did I leave off?` starts chats in agents that have no always-on rule.
- `Record a note: The payment sandbox needs TLS 1.2.` saves a durable [note](../glossary.md#note).
- `Park this. Next step is POST /charges.` saves a [park](../glossary.md#park) with your [resume](../glossary.md#resume) line.

## Turn off or remove

Run `mental uninstall` to remove the skill folders, managed rule blocks, Antigravity hook entries, and `~/.config/opencode/plugins/mental-track.js`.

## Limits

Mental writes no always-on rule for Antigravity (it leaves `~/.gemini/GEMINI.md` untouched), Windsurf, Cline, or Kiro. None of these apps gets a session-start hook, a panel, or automatic MCP setup.

Antigravity hooks capture tool calls and stops (`PostToolUse` and `Stop`), not user prompts.

Mental writes no Kiro files, and `mental doctor` does not detect Kiro. Connect Kiro or any app without a shell through the [MCP server](mcp.md) by hand.

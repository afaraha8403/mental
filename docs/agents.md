# Work with AI agents

Mental teaches your AI coding agents to read where you left off and write down what changed before a chat ends. One install covers the apps on your computer, and every agent reads and writes the same Markdown files.

## What an agent does in one chat

Most agents run the `mental` command in their shell using the skill and rule that Mental installs. Apps that cannot run shell commands connect through the [MCP server](agents/mcp.md) instead. Optional [hooks](agents/hooks.md) and host panels add context or show status, and neither writes records on its own.

```mermaid
sequenceDiagram
  accTitle: What an agent reads and writes during one chat
  accDescr: At the start of a chat, the agent runs where and heartbeat to read your Markdown files. During work, it searches past records and logs choices or loose ends. At the end, it writes a handoff and resume step back to disk.
  participant You
  participant Agent
  participant Mental as Mental CLI
  participant Files as Markdown files
  You->>Agent: Give a task
  Agent->>Mental: Check where, heartbeat
  Mental->>Files: Read project records
  Mental-->>Agent: Return JSON state
  Agent->>Mental: Search and log items
  You->>Agent: Ask to hand off
  Agent->>Mental: Write handoff
  Mental->>Files: Save Markdown files
```

At the start of real work, the agent checks the active project with `mental where --json` and reads the [heartbeat](glossary.md#heartbeat). During the task, it searches prior records before suggesting an approach and records [decisions](glossary.md#decision), [notes](glossary.md#note), or [attention items](glossary.md#attention-item) as they come up. When you pause or finish, it saves a [park](glossary.md#park) or [handoff](glossary.md#handoff) with the exact [resume](glossary.md#resume) step.

The skill tells agents with a shell to run `mental` with `--json` instead of searching `~/.mental` or `.mental` directly. Mental follows a [fail-open](glossary.md#fail-open) rule: if `mental` is missing or returns an error, the agent mentions the problem and continues your coding task.

## What each app gets

Automatic setup copies Mental's skill and rule files into your user folders, even for apps you have not installed. `mental doctor` triggers setup, but `mental --version` does not. See [Install and upgrade](install.md) for the exact file list and how to skip first-run setup.

### Instructions and panels

| App | Instructions written | Panel | Guide |
| --- | --- | --- | --- |
| Claude Code (CLI and Desktop Code) | Skill, rule, `CLAUDE.md` block | `/mental` panel (2.1.287+) | [Claude Code and Desktop](agents/claude-code.md) |
| Claude Desktop (Chat) | None | None | [MCP server](agents/mcp.md) |
| Cursor | Skill and global rule unless the plugin supplies the rule | Separate `.vsix` extension | [Cursor](agents/cursor.md) |
| GitHub Copilot CLI | Shared `~/.agents` skill, no rule | None | [Copilot and VS Code](agents/copilot.md) |
| Codex and ChatGPT | Shared skill, `~/.codex/AGENTS.md` block | None | [Codex](agents/codex.md) |
| OpenCode | Skill, plus `CLAUDE.md` or own `AGENTS.md` | None | [OpenCode and others](agents/opencode.md) |
| Antigravity | Skill in `~/.gemini/config/skills/mental` | None | [OpenCode and others](agents/opencode.md) |
| Windsurf and Cline | Shared `~/.agents` skill, no rule | None | [OpenCode and others](agents/opencode.md) |
| T3 Code | Uses the agent it runs | None | [T3 Code](agents/t3-code.md) |
| VS Code and Kiro | None written by Mental | None | [MCP server](agents/mcp.md) |

### Hooks and MCP auto-setup

These features are off by default. The table shows what each app supports after you enable the feature.

| App | Session-start summary | Track activity events | MCP auto-setup |
| --- | --- | --- | --- |
| Claude Code (CLI and Desktop Code) | Yes | Yes | Yes |
| Cursor | Yes | Yes | Yes |
| GitHub Copilot CLI | No | Yes | No |
| Codex and ChatGPT | No | No | Yes, when `~/.codex` exists |
| OpenCode | No | Yes (plugin file) | No |
| Antigravity | No | Tool and stop only | No |
| T3 Code | From its agent | From its agent | Yes (when `userdata` exists) |
| Claude Desktop Chat, VS Code, Windsurf, Cline, Kiro | No | No | No (add by hand) |

CI checks the layout of Mental's skill and config files, and it does not launch any desktop app UI. To test a host on your computer, open a fresh chat in `acme/shop` and ask `Where did I leave off?`.

## What the agent does on its own and what needs your yes

Mental's skill splits routine continuity from changes that affect settings, repositories, or external services.

| Done without asking | Needs your yes first |
| --- | --- |
| Read state (`where`, `heartbeat`, `brief`, `search`, `list`, `show`, `why`) | Turn on optional features (`hooks`, `mcp`, `track`, `trailer`, `failures`) |
| Write routine records (`park`, `journal`, `handoff`, `attention`, `decide`, `note`) | Add repository files (`mental install --project`) |
| Repair missing home files or git ignores once per session (`mental doctor --fix`) | Start using Mental Pro (`login`, `sync`, `team share`) |
| Continue your coding task if `mental` fails | Apply plans or model repairs (`apply`, `doctor --apply`) or delete data |
| | Mark a record as checked by a person (`confirm`) |

`mental doctor --fix` can also redact saved records. The skill allows `supersede` or `obsolete` when you ask or the evidence is clear.

> [!NOTE]
> Agents never set [decision-model](glossary.md#decision-model) API keys. Run `mental option decide` yourself in a terminal when you want to add or change a key.

## Let your agent judge

Some upkeep needs judgement: which records belong together, which topic a record has, which sentence of a meeting matters. Your agent can judge that, so these commands work without a decision-model key. Mental lists the candidates, the agent decides, and Mental writes only what the agent approved.

```bash
mental retag --json > plan.json
```

The agent opens `plan.json`, reads the excerpts, corrects the items and sets `"approved": true` on the right ones. It then runs:

```bash
mental apply plan.json --via claude-code
```

```text
applied  tag    notes/dev-server-port.md
1 applied, 0 skipped, 0 rejected, 3 left without a decision
```

| Command | What the plan lists |
| --- | --- |
| [`mental relink`](cli/lookup.md#relink) | Pairs of records that may belong together |
| [`mental retag`](cli/lookup.md#retag) | Records without a topic tag |
| [`mental extract`](cli/lookup.md#extract) | Sentences of a meeting transcript or a text file |
| [`mental distill`](cli/write.md#distill) | Lasting facts in journal entries and closed attention items |

A plan writes nothing. Each item starts as not approved. If a record changes after the plan was made, `mental apply` skips that item and says so. An item marked `"rejected": true` does not come back.

## Read the receipt, then check the real files

At the end of any turn where the agent ran `mental`, the skill tells it to print a short receipt outside code blocks. The receipt lists up to four items with writes first, appends `+N more` if more ran, and includes titles without links.

```text
🧠 **Mental**
- 🎯 **Decision** › *decided* › Use idempotency keys for payments
- 🚦 **Attention** › *recorded* › Ask Ben who owns the refund webhook
```

Reads with no title drop the third segment, such as `- 🔍 **Read** › *heartbeat*`. Turns that ran no `mental` command print no receipt.

> [!WARNING]
> The agent writes the receipt itself. The `mental` CLI does not print or check it, so an agent can forget it or report the wrong title.

## What you should check

1. Run `mental` or `mental list` to confirm what Mental saved in `acme/shop`.
2. Run `mental doctor` after an install, upgrade, or app change.
3. Review [Needs eyes](glossary.md#needs-eyes) items and open decisions yourself.
4. Update host plugins separately after an npm upgrade. Run `mental install` to refresh the copied skills and rules.

`mental doctor` flags missing Claude Code, Codex, or Cursor files even if you do not use those apps. It checks files on disk and cannot prove that an app loaded Mental's skill.

## For people who write agents or skills

If you build your own agent integration, treat the CLI with `--json` as the stable contract. See [JSON and exit codes](json.md) and the [CLI commands](cli.md) for envelope shapes, exit codes, and flags.

- Run `mental schema --json` to inspect commands, flags, examples and MCP inputs. It does not describe response fields.
- Start a task with `mental where --json` and `mental heartbeat --json`, or `mental brief --json` for a compact packet. Background panels should pass `--passive` on `heartbeat` so they never refresh a [Track](track.md) clock.
- Pass `--via <host>` on `park`, `journal`, `handoff`, `attention`, `decide`, `note`, `focus` and `track`. Use a lowercase token (1 to 24 characters: `a-z`, `0-9`, `.`, `_`, `-`, starting with a letter). Never pass an email address, URL, path, or session ID.
- Follow the fail-open rule when `mental` is missing or exits non-zero, and never grep `.mental` or `~/.mental`.

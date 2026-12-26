# Why Mental is built this way

AI coding agents can lose their place when a chat ends. A git diff rarely tells the next agent where to resume. This page explains why Mental uses plain local files behind a small CLI and names the trade-offs of each choice.

## What Mental stores that git and chat do not

Git tracks files, diffs, and commits. A new chat or a different agent may not have the previous conversation. Rebuilding where a task stood is the expensive part when a stretch of work, called a [hop](glossary.md#hop), ends.

Say Ada fixes a bug in `acme/shop` where checkout charges a customer twice. Git shows the code diff, while Mental stores three things the diff leaves out:

- The [resume](glossary.md#resume), which is the exact next step for the next chat.
- Decisions that git cannot explain, such as using idempotency keys for payments.
- Open [residue](glossary.md#residue), meaning loose ends like asking Ben who owns the refund webhook.

| Git records | Mental records |
| --- | --- |
| Files and diffs | Current focus |
| Commit messages | Why a choice limits later work |
| Branch and uncommitted changes | Loose ends still in the air |
| Commit history | One exact resume line |

Mental does not replace git, your issue tracker, or `PLAN.md`. It stores the working state that sits between them. See [The research](research.md) for the studies behind this split.

## Why plain Markdown files instead of a database

Your journal entries, decisions, attention items, and notes live as plain Markdown files with a short YAML header. You can read, edit, or back up those files with any tool, even if Mental is gone tomorrow.

Search uses a derived SQLite index in your cache folder, and `status/current.md` caches a summary. Mental can rebuild the search index and the status snapshot from the Markdown files at any time.

Not every file under `~/.mental` rebuilds from Markdown:

- Optional time-tracking hours live only in `time.sqlite` inside each project folder.
- Options and decision-model API keys live only in `config.json`.
- Project links in `bindings.json` for repositories without a git `origin` remote cannot be inferred from git.

Plain files carry real trade-offs. Mental does not encrypt records at rest. On POSIX, it restricts both `config.json` and `pro.json` to owner access (`0600`). Search has no regular expressions and searches records rather than source files.

> [!WARNING]
> Do not place `~/.mental` inside Dropbox, iCloud, or Syncthing. Cloud folder sync breaks file locks and indexes. Use [backups](backup.md) or [Mental Pro](pro.md) to move records between computers.

## Why a CLI instead of a daemon or MCP-only server

Most Mental commands start, do one job, print, and exit. A coding agent with shell access can call `mental` with `--json` without configuring a server or maintaining a background process.

The optional [MCP server](agents/mcp.md) serves clients without a shell by calling the same command handlers as the CLI. Journal entries use a file lock. Record commands can attach git context and, by default, remove recognized credential patterns before writing.

```mermaid
flowchart TD
  accTitle: How people and agents reach Mental records through one CLI layer
  accDescr: People in a terminal, agent skills, and the optional MCP server all call the Mental CLI. The CLI reads and writes Markdown files under ~/.mental and updates the derived SQLite search cache.
  A[You in a terminal] --> D[Mental CLI]
  B[Agent skill and rule] --> D
  C[Optional MCP server] --> D
  D --> E[Markdown files in ~/.mental]
  D --> F[Derived search cache]
```

The [local dashboard](dashboard.md) reads records. Session hooks load context, while activity hooks can update a running Track clock. Editor panels can run commands when you click a button.

Starting Node took about 19 ms on our test computer. Clients that keep `mental serve` running skip that startup cost. The [benchmarks](benchmarks.md) measure the underlying functions, not a complete MCP request.

## Why not your agent's built-in memory

An agent's built-in memory may stay inside one app. Say Ada investigates the `acme/shop` bug in Claude Code on a laptop and opens Cursor the next day. Cursor may not have that conversation.

Mental separates project continuity from the coding app, called the [host](glossary.md#host). Agents on one computer can use the same project folder, called a [bundle](glossary.md#bundle). Mental keeps session state apart from static project instructions such as `AGENTS.md` and `CLAUDE.md`. It links to `PLAN.md` rather than copying it.

The trade-off is that your agent must follow its Mental skill and rule. In a tool with neither shell access nor MCP, you run `mental` yourself or paste a read-only [brief](glossary.md#brief) into the chat.

## Why local-first and outside git

Mental stores each project under `~/.mental/projects/<id>/` by default, outside your repository. Your git history stays clean, and working notes never cause merge conflicts or land in a pull request by accident.

By default, clones on one computer share a bundle when their git `origin` matches one project. Mental can recognize a moved clone by a unique `origin` or a known `.mental-id`. Without either, Mental uses the folder path. Link a moved folder or a new worktree before writing to avoid starting a separate project. See [Repositories and clones](identity.md).

Core Mental runs offline with zero runtime npm dependencies and no required server. You can move records with [backups](backup.md) or share a project with `handoff --share`. Opt-in features such as [Mental Pro](pro.md) sync and [decision models](decide.md) send record text over the network. Mental Pro sync is not end-to-end encrypted. See [Privacy and security](pro/privacy.md).

## What Mental refuses to do

Mental leaves several features out on purpose:

| Mental will not | Why |
| --- | --- |
| Block your coding work | Mental must [fail open](glossary.md#fail-open). A missing or broken install never stops your work. |
| Auto-journal every turn | Hooks do not write journal entries. Save one when you pause or finish work. |
| Store chat transcripts | Transcripts bury the signal. Extract loose ends and decisions, then drop the transcript. |
| Act as a todo app or secret store | Attention items are cues, not a backlog. Redaction catches credential shapes, not all secrets or personal data. |
| Invent hours from git commits | Optional [time tracking](track.md) requires a terminal for backdating and customer text for external exports. |
| Install the CLI or set keys silently | Editor plugins never install the CLI or start MCP on their own. MCP refuses to set API keys. |

## Where to go next

- [How Mental works](concepts.md): the daily loop, the four record types, and where files live.
- [The research](research.md): studies on supervision, verification load, and context switching.
- [Benchmarks](benchmarks.md): measured command latency and how to run the suite on your computer.
- [Glossary](glossary.md): short definitions of every Mental term.

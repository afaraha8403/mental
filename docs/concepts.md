# How Mental works

Mental saves your next step, decisions, loose ends and notes in plain Markdown files outside git. A new coding chat can read those files and pick up where the last chat stopped.

## The continuity loop

At each pause or stopping point, you or your agent save a short summary and the exact next step. Mental writes that [hop](glossary.md#hop) into a dated Markdown file under `~/.mental`. When the next chat opens in the same repository, Mental reads the latest [resume](glossary.md#resume), open loose ends and settled decisions in one [heartbeat](glossary.md#heartbeat).

```mermaid
flowchart LR
  accTitle: How work moves from one chat to the next
  accDescr: A chat saves its next step into ~/.mental when you pause or hand off. The next chat reads the heartbeat and resumes from that line.
  A[Work] --> B[Park or stop]
  B --> C[~/.mental]
  C --> D[Read heartbeat]
  D --> E[Next chat]
```

Reading the heartbeat adds no journal entry. It can refresh a running [Track](track.md) clock. Use `mental heartbeat --passive` to leave the clock alone.

## The four record types

Mental separates project memory into four plain Markdown record types. Each type answers a different question so the daily view stays short while older facts stay searchable.

| Record | Question it answers | Example in `acme/shop` | Shown in heartbeat |
| --- | --- | --- | --- |
| [Journal](glossary.md#journal) | Where did I stop, and what comes next? | Add the idempotency key to `POST /charges`, then run the checkout tests | Latest entry |
| [Decision](glossary.md#decision) | What did we choose, and why? | Use idempotency keys for payments | Open, deferred and decided |
| [Attention](glossary.md#attention-item) | What loose end still needs follow-up? | Ask Ben who owns the refund webhook | Open and later |
| [Note](glossary.md#note) | What lasting fact should survive this task? | The payment sandbox needs TLS 1.2 | No |

Journals record motion day by day. Decisions hold active choices and their reasons. Attention items hold open questions, checks and concerns until you resolve them.

Notes hold lasting repository facts that would clutter the daily summary. They stay out of the heartbeat and appear when you search. For rules, examples and how to update or retire records, see [Decisions, notes, loose ends](records.md).

## Where your files live

By default, Mental stores project records under `~/.mental/projects/<id>/` on your computer, outside your git repository. Writing a record leaves `git status` unchanged.

```mermaid
flowchart LR
  accTitle: How a git repository maps to its Mental folder
  accDescr: Source files stay inside the git repository. Mental matches the repository through bindings.json under ~/.mental to a project folder that holds journal, decisions, attention and notes.
  subgraph Repository
    Code[Source files]
  end
  subgraph Mental home
    Bind[bindings.json]
    Proj[projects/id/]
    Rec[Record folders]
  end
  Code --> Bind
  Bind --> Proj
  Proj --> Rec
```

Run `mental where` inside a repository to see the exact folder Mental uses:

```bash
mental where
```

```text
root:    /home/ada/.mental/projects/944e0033-db79-4823-8f60-7f4f81557918
id:      944e0033-db79-4823-8f60-7f4f81557918
mode:    home
reason:  matched origin github.com/acme/shop at path
gitRoot: /home/ada/code/shop
```

Mental links a repository to its project folder through a [binding](glossary.md#binding) in `~/.mental/bindings.json`. It matches repositories by git `origin` URL when one exists, or by folder path otherwise. See [Repositories and clones](identity.md) for clones, worktrees and forks.

Every record is an ordinary Markdown file with a short YAML header. You can read or edit any file in your editor, and Mental updates its search index before your next search. The search index lives in your user cache folder and rebuilds safely if deleted.

> [!NOTE]
> The search index is a rebuildable cache, but optional [time tracking](track.md) stores your only copy of logged hours in `time.sqlite` inside the project folder. Do not delete `time.sqlite`, and do not delete the Mental Pro sync database in the cache folder if you use sync.

For the full folder layout and sample files, see [Files and format](files.md).

## Who writes records

Your coding agent writes most records during normal work, and you can run the same `mental` commands in your terminal at any time. Mental reaches agents through two paths:

- **Skill and rule:** The main path. Mental installs a short rule and a skill file for supported agents, and the agent calls `mental` with `--json` in its shell.
- **MCP server:** For apps without a shell, `mental serve` exposes a subset of CLI commands through an [MCP server](agents/mcp.md).

Optional hooks and editor panels show your current state or send a prompt into chat. Neither a hook nor a panel writes records by itself.

The skill asks your agent to list what it wrote at the end of a turn under a short Mental receipt. The CLI does not print or verify that receipt, so run `mental` or `mental list` whenever you want to confirm what landed on disk. For per-app setup and limits, see [How agents use Mental](agents.md).

## What happens without Mental

Mental [fails open](glossary.md#fail-open). If Mental is not installed, is missing from `PATH`, or returns an error, your code, git history and coding chats continue without interruption.

In a fresh repository, `mental where` and `mental heartbeat` do not create a project ID. `mental status`, `mental install` or your first record creates one. A normal uninstall keeps your records but removes Mental's commit hook in the current repository.

## Less common cases

### You run Mental outside any git repository

Commands outside a git repository write directly into `~/.mental/`, in folders such as `~/.mental/journal/` and `~/.mental/notes/`. Mental treats that folder as your personal [bundle](glossary.md#bundle) for work that does not belong to a codebase.

### You want records inside the repository folder

Run `mental doctor --fix-ignore` first, so git ignores the folder. Use `mental local --import` the first time you switch this clone to local mode. It copies your home records into `./.mental/` only if the clone is not already in local mode.

Commands that pack or restore records, such as `mental backup`, skip these folders. Read [Repositories and clones](identity.md) before you switch.

## Where to go next

- [A working day](daily.md): follow Ada from morning to handoff with real commands and outputs.
- [Decisions, notes, loose ends](records.md): pick the right record type, tag, update and retire old facts.
- [How agents use Mental](agents.md): see what each coding app supports and how to check setup.

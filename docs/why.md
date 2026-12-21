# Why Mental CLI

You lose your place when you switch between chats, agents and projects. Rebuilding it from chat history is slow and tiring. Mental writes your place down, so that you do not have to rebuild it.

## The problem

An AI coding agent is an assistant, in an app such as Claude Code or Cursor, that reads and changes the code in your repo. Each new chat with an agent starts with no memory of the last one. If you run several agents on several projects, you lose your place many times a day.

So you rebuild your place by hand. You scroll old chats, read diffs and try to remember why you made a choice. That rebuild is the tiring part. Research from 2024–2026 names three causes: **supervisory engineering work**, **verification load** and **stealth context switching**. The citations are in [The research](./research.md).

Git already records **what** changed. The expensive part comes when a [hop](#hop "One stretch of work on a task, from start to the next stopping point.") ends, for example at a weekend, with a new agent or in a second clone. Then you need the rest: where you left off, why you made a choice, what is still open, and the exact next action. Mental stores only that.

## What Mental keeps

Git records what changed. Mental records three things that git cannot explain:

- The [resume](#resume "The exact next step, written so the next chat can start on it at once."): the exact next step.
- Each [decision](#decision "A choice that limits later work, saved with the reason for it.") that git cannot explain, with the reason for it.
- The [residue](#residue "Loose ends that are not finished, such as a concern or a result nobody has checked."): loose ends that are still "in the air".

| Git knows | Mental CLI knows |
| --- | --- |
| Files and diffs | The current focus |
| Commit messages | Why a choice limits later work |
| Branch and uncommitted changes | Residue that is still in the air after a hop |
| History | One exact resume line |

Mental CLI does not replace git, your issue tracker or `PLAN.md`. It holds the small amount of context that those systems cannot see.

## Who writes it

Your agents write it. **The agent is the scribe.** After you install Mental, agents call the CLI while you work, so you do not keep a [journal](#journal "A dated Markdown file. Each hop adds one section with what changed and the next step.") by hand. Each entry is written for the person who comes back in two weeks.

You read it. Type `mental` to see the [heartbeat](#heartbeat "A quick read of where this repo stands: next step, last outcome, git, open items.") for the current repo. Type `mental pulse` to see the [pulse](#pulse "One short row per project, so you see all your repos at once."), one row for each of your projects.

## The contract

1. **The [OKF](#okf "The file format Mental writes: plain Markdown files with a short YAML header.") Markdown files are the [source of truth](#source-of-truth "The Markdown files are the record; Mental can rebuild everything else from them.").** If you delete the SQLite file, you lose no knowledge.
2. **Only the CLI writes.** People type `mental`. Agents call `mental … --json`.
3. **Data lives in your home folder by default.** Mental keeps it in `~/.mental`, in one folder for each project UUID. It uses a `./.mental` folder in the repo only after you run `mental local`.
4. **Identity survives a move.** Two clones of the same origin share one [bundle](#bundle "Your Mental folder for one project, usually ~/.mental/projects/<id>/.") (one "brain") until you run `mental split`. Across machines, `mental backup` and `mental restore` merge each project by its UUID. Newer work on the target machine stays.
5. **[Fail open](#fail-open "If Mental is missing or breaks, your coding work still continues.").** If Mental CLI is missing, your coding work must continue.
6. **Private by default.** Never commit the Mental data. Never write secrets.

```mermaid
flowchart LR
  OKF["OKF files"] --> CLI["Mental CLI"]
  CLI --> OKF
  CLI --> IDX["Derived sqlite"]
  IDX --> Search["search / list / show"]
  Rule["Tiny always-on rule"] --> Skill["Mental skill"]
  Skill --> CLI
  MCP["Optional MCP"] --> CLI
```

The layers always stack in one order, and they never invert: files → resolver → CLI → index → skill / rule / hooks / MCP.

## What Mental CLI is not

- Not a todo app, a GTD system or an issue tracker.
- Not a store for chat transcripts. Take the residue out of a transcript, then throw the transcript away.
- Not a second `PLAN.md`. Point at the plan with `--against`. Do not copy it.
- Not a secret store.
- Not a hosted SaaS, a vector database or a graph as the source of truth.
- Not a standing TUI. `mental` prints the heartbeat and exits. The optional `mental dashboard` is a localhost page over the same read paths, not a terminal session. Views and flags are in [Dashboard](./dashboard.md). The Claude and Cursor panels are in [Host UIs](./hosts.md).
- Not a time log that is rebuilt from git. The optional Track clock is off by default. When you turn it on, it records [wall time](#wall-time "Time from the start of a clock to its last activity.") and [billable](#billable "Wall time by default; a project can switch to active time.") time automatically. It keeps a private and a customer-ready description, and it makes a dated client export. See [Time tracking](./track.md).

## Vocabulary

Mental writes these files in each project bundle. Each word has a fuller entry in the [Glossary](#glossary).

| Type | Path | When to write |
| --- | --- | --- |
| Journal | `journal/YYYY-MM-DD.md` | One section at each real task boundary |
| Decision | `decisions/YYYY-MM-DD-slug.md` | A choice that limits later work |
| Attention | `attention/YYYY-MM-DD-slug.md` | Residue in the air (`direction`, `concern`, `thread` or `verify`) |
| Note | `notes/slug.md` | A lasting fact that saves a future investigation |
| Status | `status/current.md` | A cache you can throw away. It is not the source of truth. |

The heartbeat shows at most **7** open or later [attention items](#attention-item "One saved loose end, with a kind and a status (open, later or resolved)."). `verify` items come first, under [Needs eyes](#needs-eyes-in-the-air-later "Heartbeat groups: items a person must check, other open items, and items saved for later."). Use `--status later` for "come back to this". That is an attention item, not a [note](#note "A hard-to-find fact about the repo that saves a future investigation."), and it needs no second command. In a terminal, the heartbeat lists Later apart from In the air.

Resolve residue when it is done. Residue that never closes becomes a graveyard that nobody reads. The Settled list shows the titles of the 7 newest settled decisions. The `Hops` line counts today's [parks](#park "Save your place when something interrupts you.").

See [Identity](./identity.md) for how a repo finds its bundle, and the [CLI reference](./cli.md) for the write commands.

## Glossary

Mental uses a few words of its own. Each page links the first use of a word to its entry here. Hover the link to read the short version.

### hop

One stretch of work on a task, from the moment you start to the next stopping point. A hop ends when you stop, switch tasks or hand the work to another chat. Mental saves each hop as a [journal](#journal) entry.

### journal

A dated Markdown file, one per day (`journal/YYYY-MM-DD.md`). Each [hop](#hop) adds one section: what changed, and the [resume](#resume) for the next hop.

### resume

The exact next step, written so that the next chat can start on it at once. "Run the migration test, then fix the date column" is a resume. "Continue the work" is not.

### park

Save your place when something interrupts you: `mental park`. Mental writes a [journal](#journal) section with a [resume](#resume), so you can come back later.

### handoff

A planned stop: `mental handoff`. Mental writes the [journal](#journal) section, then shows the [heartbeat](#heartbeat) so you see what the next hop starts from.

### heartbeat

A quick read of where one repo stands: the [resume](#resume), the last outcome, git state, today's [hops](#hop), open [residue](#residue) and decisions. Type `mental` (or `mental heartbeat`) to see it.

### brief

One packet that you paste into a new chat or another [host](#host), so that it continues the work: `mental brief`. It holds the resume, the last hop, git state and the open items.

### residue

Loose ends that are not finished: a concern, something a teammate said, a "come back to this", a result that nobody has checked. Mental saves each one as an [attention item](#attention-item), so that it does not get lost in chat history.

### attention item

One piece of [residue](#residue), saved as a file in `attention/`. Each item has a kind (`direction`, `concern`, `thread` or `verify`) and a status (`open`, `later` or `resolved`).

### Needs eyes, In the air, Later

The three groups of open [attention items](#attention-item) in the [heartbeat](#heartbeat). **Needs eyes** holds `verify` items: results that a person must check. **In the air** holds the other open items. **Later** holds items that you marked "come back to this". The heartbeat shows at most 7.

### decision

A choice that limits what you do later, saved with the reason for it. Git shows what changed. A decision shows why. An open decision is **unsettled**. A closed one is **settled**, and the heartbeat lists the 7 newest.

### note

A fact about the repo that is hard to find again and saves a future investigation. For example: "The staging database resets every Sunday."

### supersede

Mark a [note](#note) or [decision](#decision) as replaced by a newer one: `mental supersede`. Search results then point to the newer file.

### obsolete

Mark a [note](#note) or [decision](#decision) as no longer true, with nothing to replace it: `mental obsolete`.

### pulse

One short row for each project on this computer, so you can see all your repos at once: `mental pulse`.

### bundle

Your Mental folder for one project, usually `~/.mental/projects/<id>/`. It holds the [journal](#journal), decisions, attention items and notes. Two clones of one repo share one bundle (one "brain") until you split them.

### binding

The link from a git clone to its [bundle](#bundle). Mental keeps the bindings in `~/.mental/bindings.json`. The folder path is not the id.

### OKF

The file format that Mental writes: plain Markdown files with a short YAML header, in four folders (`journal`, `decisions`, `attention` and `notes`). You can read them in any editor.

### source of truth

The [OKF](#okf) files are the record. Mental can rebuild everything else, such as the search index and the status file, from them. Short form: **SoT**.

### fail open

If Mental is missing or something goes wrong, your coding work continues. The agent finishes the task and then tells you how to fix Mental.

### host

The app that runs your AI coding agent, for example Claude Code, Cursor, GitHub Copilot, Codex, OpenCode or Antigravity.

### via

The host that wrote a record. Agents pass it as `--via`, for example `--via claude-code`.

### interval

One run of the optional Track clock, from start to stop. Older pages call it a **sit-down**. A day can have several intervals.

### wall time

The time from the start of an [interval](#interval) to its last activity. Idle time after the last activity, such as a night away, does not count.

### active time

The part of [wall time](#wall-time) that you spent on the task: your prompts, your reading of a reply and your back-and-forth with the agent. A gap of more than 5 minutes between two of your events counts as 5 minutes when it ends in your prompt, and does not count otherwise. Time that the agent ran on its own does not count either. That time is [agent-busy time](#agent-busy-time). Older pages and the JSON field `active_seconds` use this same name. The JSON field `human_active_seconds` is the same number.

### agent-busy time

The time the agent spent in a turn, a tool run or a subagent run, whether or not you were there. A project that bills [active time](#active-time) does not bill it.

### billable

The time you bill for an [interval](#interval). By default it is the [wall time](#wall-time). A project can bill the [active time](#active-time) instead with `mental option track-billable active`. When hooks did not measure active time, Mental still uses the wall time. You can set a different value when you stop the clock.

### decision model

An optional AI model, used with your own API key, that improves search, link suggestions and `mental doctor` results. Older pages call it **Jev**, after the TypeSafe Jev model. You set the key with `mental option decide`.

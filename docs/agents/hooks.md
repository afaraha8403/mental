# Hooks for session start and Track

Mental hooks are off by default. Turn them on to give each new chat in Claude Code and Cursor a short project summary. With [failure memory](#remember-failures-that-come-back) on, they note shell commands that keep failing. They also let [Track](../track.md) measure [active time](../glossary.md#active-time) in five hosts.

## Turn hooks on or off

Turn hooks on for your user account:

```bash
mental hooks on
```

```text
hooks on: /home/ada/.cursor/hooks.json, /home/ada/.claude/settings.json
```

To remove Mental's entries from every host file while keeping your other hooks, run:

```bash
mental hooks off
```

Hooks apply to your user account across projects. Passing `--this` fails.

> [!TIP]
> Prefer `mental hooks on` over `mental option hooks on`. On invalid JSON in a host file, `mental hooks on` stops before saving. `mental option hooks on` saves `on` first, even if it cannot write the hooks.

## Which hooks Mental writes and where they live

Mental manages session-start hooks, Track activity hooks and one failure hook. `mental option track on` and `mental option track off` update activity hooks only when hooks are already on.

```mermaid
flowchart TD
  accTitle: Which hook files Mental writes
  accDescr: When hooks are off, Mental writes no hook files. When hooks are on, Mental writes session-start hooks for Claude Code and Cursor. When Track is also on for at least one project, Mental adds activity hooks for installed hosts.
  A{Hooks on} -->|No| B[No hook files]
  A -->|Yes| C[Session-start hooks]
  C --> D{Track on anywhere}
  D -->|No| E[Session start only]
  D -->|Yes| F[Add activity hooks]
```

| App | File updated | Hooks written |
| --- | --- | --- |
| Cursor | `~/.cursor/hooks.json` | Session start and Track activity (prompt, tool, subagent stop, stop) |
| Claude Code | `settings.json` in `~/.claude` and each profile | Session start (plus post-compaction) and Track activity (prompt, tool, subagent start and stop, stop) |
| GitHub Copilot CLI | `~/.copilot/hooks/mental-track.json` (or `$COPILOT_HOME`) | Track activity only (when Copilot folder exists) |
| Antigravity | `mental-track` key in `~/.gemini/config/hooks.json` | Track activity only: tool and stop (when Antigravity files exist) |
| OpenCode | `~/.config/opencode/plugins/mental-track.js` | Track activity only (when OpenCode files exist) |

Mental keeps unrelated entries in shared files. Do not add your own hooks to `mental-track.json` or `mental-track.js`: Mental replaces or removes those files. In Claude Code, `mental hooks on` removes older Mental `PreCompact` entries because `SessionStart` already covers compaction. Both hook types call `mental` from `PATH` (`mental.cmd` on Windows).

## What a new chat receives at session start

In Claude Code and Cursor, a new chat receives a short text summary of `acme/shop` as added context:

```text
# Mental — where this repo stands
Pick up here: Add the idempotency key to POST /charges, then run the checkout tests
Last hop: Investigate checkout double-charge
Needs you (1):
- thread: Ask Ben who owns the refund webhook
Open decisions: none
Branch: main · last commit 6c72407 Add checkout charge endpoint
Next: run `mental heartbeat --json` for the full picture; record with `mental park|attention|decide … --via claude-code`.
```

The summary text caps at 4,000 characters by shortening lists and omits `later` items. With [team sync](../pro/team.md), it adds a `Team:` line when teammates have active work. In a repository with no Mental project, it prints a short placeholder and does not create a project.

Session-start hooks only read. They never update the search index, never write a journal entry when a chat closes, and always exit with code 0.

## What Track activity hooks store and skip

Activity hooks record the clock ID, timestamp, event kind and, when available, the subagent ID and start time in `time.sqlite`. They never store prompt text or tool contents. On `stop` in Claude Code, the hook checks the last 256 KB of the transcript to identify machine-sent prompts.

| Rule | Behavior |
| --- | --- |
| Clock control | Never starts, stops, or reopens a clock |
| Tool debounce | Drops a tool event within 20 seconds of the previous event |
| Last seen | Refreshes last-seen time on the focused clock so long runs stay live |
| Lock and timeout | Waits up to 250 ms for the database. Mental requests a 5-second timeout except in OpenCode. |
| Background mode | Claude Code runs prompt, tool, and subagent-start hooks asynchronously |
| Cursor imports | Imported Claude Code hooks stay silent inside Cursor so events never count twice |

## Remember failures that come back

An agent often meets the same error in chat after chat, because nobody wrote down the fix. Mental can keep count for Claude Code. This is off by default. Turn on both the option and the hooks:

```bash
mental option failures on
mental hooks on
```

Claude Code then tells Mental about each shell command that failed. Mental keeps the program name, such as `npm run`, and the one line that says what went wrong. When the same failure happens in a second session, `mental failures` lists it, the heartbeat mentions it, and `mental distill` offers it as a possible note.

| Rule | Behavior |
| --- | --- |
| What is stored | Program name, one error line of up to 240 characters, a count and dates. Not the full command, not its output. |
| Secrets | Known credential shapes and the values in your `.env*` files become `[REDACTED]`. A password in a normal sentence can still stay. |
| Where | A cache file on this computer. It is never synced, shared or backed up. |
| How long | Up to 200 kinds of failure per project, each for 60 days after it last happened. |
| Effect on your chat | None. The hook prints nothing and always exits with code 0. |

`mental failures clear` forgets the failures of a project. `mental option failures off` removes the hook.

## Fix hook problems

### Could not parse a host settings file

`mental hooks on` prints `Could not parse <file>` and exits with code 1 when a host file contains invalid JSON. Fix the JSON syntax in that file, then run `mental hooks on` again.

### New chats receive no summary

Check that `mental` is on the host's `PATH`, restart the host, and run `mental doctor`. `mental doctor` catches a missing Claude Code hook, and it does not notice a manual edit that removes Mental from `~/.cursor/hooks.json`. Run `mental hooks on` to restore both files.

### Active time stays empty in Track

Active time stays empty when hooks are off or when no clock ran. It also stays empty when the host has no activity hooks, such as [Codex](codex.md).

### Activity hooks fire in projects where Track is off

When hooks are on, enabling Track in one project adds activity hooks across your account. In repositories where Track is off, the hook records no activity.

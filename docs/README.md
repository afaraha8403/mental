# Mental documentation

AI coding agents forget where you left off when a chat ends. Mental saves your next step, decisions and loose ends in plain Markdown files on your computer, so the next chat starts where you stopped.

```mermaid
flowchart LR
  accTitle: How Mental carries work from one chat to the next
  accDescr: Before a chat ends, the agent saves the next step in ~/.mental. The next chat reads that step.
  A[Agent hands off] --> B[Next step saved]
  B --> C[~/.mental files]
  C --> D[Next chat reads it]
```

Run `mental` inside any repository to see where work stands:

```bash
mental
```

```text
[mental] Add the idempotency key to POST /charges, then run the checkout tests

Now     Investigate checkout double-charge  (15:49)
Git     main (clean)
        fadfaf3 Add checkout charge endpoint
Hops    1
In the air
  [thread] Ask Ben who owns the refund webhook
Unsettled
  none
Settled
  Use idempotency keys for payments

more · mental doctor · mental search · mental --help
```

## I want to …

### Start with Mental

- [Quickstart](quickstart.md): install Mental and watch a new chat pick up your last step.
- [Install and upgrade](install.md): shell installers, npm, agent setup and uninstall.
- [How Mental works](concepts.md): the loop, the four record types, where files live and who writes them.
- [A working day](daily.md): follow Ada from morning check-in through an interruption, handoff and next morning.
- [Decisions, notes, loose ends](records.md): pick the right record type, tag, update, supersede, move or remove it.

### Search and manage local data

- [Find what you wrote](search.md): find old decisions, notes and why a file changed.
- [The local dashboard](dashboard.md): browse records in a local web view.
- [Repositories and clones](identity.md): clones, worktrees, forks and local folders.
- [Back up and move](backup.md): move to a new computer or hand one project to another person.
- [Track your time](track.md): optional wall, active and billable hours per project.
- [Decision models](decide.md): optional help for search recovery, links and tags.

### Connect my coding agent

- [How agents use Mental](agents.md): what an agent reads and writes, the receipt and consent rules.
- Per-app setup: [Claude Code and Desktop](agents/claude-code.md), [Cursor](agents/cursor.md), [Copilot and VS Code](agents/copilot.md), [Codex](agents/codex.md), [OpenCode and others](agents/opencode.md) and [T3 Code](agents/t3-code.md).
- [MCP server](agents/mcp.md): tools for clients without a shell.
- [Hooks](agents/hooks.md): optional session-start context and Track activity.

### Sync across computers or a team with Mental Pro

- [Mental Pro](pro.md): compare free local storage, personal sync and team sync.
- [Set up sync](pro/start.md): connect your first computer, repository and second computer.
- [How sync works](pro/sync.md): what syncs, conflicts, deletes and held-back secrets.
- [Share with your team](pro/team.md) and [See what teammates do](pro/awareness.md): share decisions and spot colliding work.
- Account details: [The web app](pro/app.md), [GitHub sign-in and app](pro/github.md), [Computers and profiles](pro/devices.md), [Plans and limits](pro/plans.md) and [Privacy and security](pro/privacy.md).

### Fix a problem

- [Troubleshooting](troubleshooting.md): symptoms, causes and every `mental doctor` check.
- [Sync problems](pro/troubleshooting.md): Mental Pro error messages and recovery steps.

### Look up a command or format

- Reference: [CLI commands](cli.md), [JSON and exit codes](json.md), [Files and format](files.md), [Settings and variables](config.md) and [Glossary](glossary.md).
- Background: [Why Mental](why.md), [The research](research.md) and [Benchmarks](benchmarks.md).

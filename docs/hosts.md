# Host UIs

The CLI is text. Some people want to see where things stand without typing a command. This page covers the panels that show Mental inside the app where you already work.

A [host](./why.md#host "The app that runs your AI coding agent, such as Claude Code or Cursor.") is the app that runs your AI coding agent, the assistant that edits code for you. Two hosts have a Mental panel:

- **Claude Code mod.** It draws a panel inside Claude Code and Claude Desktop.
- **Cursor extension.** It draws the dashboard in the Cursor activity bar.

T3 Code has no panel. Mental works there through the skill and adds links that T3 Code can open.

No panel writes Mental files. The **Park** and **Hand off** buttons ask the agent to write through the skill.

## Quick start

1. Install the CLI: `npm i -g @balacode/mental`.
2. Run `mental doctor`.
3. Add the panel for your host:
   - Claude Code: install the Claude plugin. Then type `/mental`.
   - Cursor: install the `.vsix` with **Extensions: Install from VSIX**.
   - T3 Code: nothing to install.

Plugin steps for each host are in [Install](./install.md#install-as-a-plugin-you-this-host).

## Claude Code mod

The mod comes with the Claude plugin. It draws a band above the prompt and a pane with your resume point, what needs you, the time clock and a browser for journals, decisions and notes.

### Requirements

- Claude Code **2.1.287** or newer. Older builds ignore the mod. The skill and the rule still work.
- Typography props need **2.1.299** or newer. Older builds still draw the mod without them.
- Check the version with `/status`.

`mental doctor` reports `claude-panel` with the Claude Code version it found on PATH. Claude Desktop bundles its own Claude Code, so use `/status` there.

### Open it

- In Claude Code, type `/mental`.
- On Claude Desktop, click the **Mental** button in the prompt footer.

Claude Desktop shows the panel in the **Code** tab for local sessions. It does not show the panel for WSL or cloud sessions.

### What it reads

The panel runs `mental heartbeat --json --passive`. `--passive` does not refresh a running time clock. One timer plans the next read, and a quiet session reads less often. When the Desktop pane is open, the panel also runs `mental brief --json --hops 8`. The browser uses `mental list` and `mental show`.

### Buttons

- **Park** and **Hand off** send a prompt to the agent on Claude Desktop. In the terminal, they put the prompt in the input box for you to send. The agent then records the [hop](./why.md#hop "One stretch of work on a task, from start to the next stopping point.") through the skill.
- **Hide** removes a concern from the footer only. The item stays in Mental.
- The **Dashboard** card starts `mental dashboard --idle-exit 30` when no dashboard answers. Then it opens `http://localhost:<port>/#/today?p=<project>`. The link uses `localhost` because Claude Desktop does not open a bare `127.0.0.1` link.

The mod is not MCP. The root plugin does not start `mental serve`. Panels in Codex and other hosts are not this mod.

## Cursor sidebar

The sidebar is a VS Code extension in `cursor-ext/`. It is not the Cursor plugin. The plugin copies the skill and the rule. The extension draws the UI.

### Install

1. Get the packaged `.vsix`. It is not part of `npm i -g @balacode/mental`.
2. In Cursor, run **Extensions: Install from VSIX**.
3. Pick the `.vsix` file.

The extension runs the `mental` command on PATH. On Windows the default command is `mental.cmd`. If the CLI is somewhere else, set `mental.cliPath`.

### What it shows

The activity-bar view embeds the dashboard Today page for the first workspace folder (`?embed=1`). If no dashboard answers, the extension starts one with `--no-open --idle-exit 30`. It finds the port through `~/.mental/dashboard.json`.

A status item shows how many items need you. Its tooltip shows the resume line.

### Commands

| Command | What it does |
| --- | --- |
| Park this session | Copies the [park](./why.md#park "Save your place when something interrupts you.") prompt and opens a new agent chat |
| Hand off this session | Copies the [handoff](./why.md#handoff "A planned stop: write the journal entry, then show where things stand.") prompt and opens a new agent chat |
| Refresh | Reloads the sidebar and the status item |
| Open the dashboard in the browser | Opens the live page |
| Stop the dashboard | Stops the server named in `dashboard.json` |

Cursor has no supported way for an extension to type into its chat. Paste the prompt from the clipboard and send it. The extension does not write the [journal](./why.md#journal "A dated Markdown file. Each hop adds one section with what changed and the next step.") itself.

## T3 Code

T3 Code runs Claude, Codex and other agents in one desktop app. Mental needs no T3 plugin. Agents run the CLI through the skill, and Mental reads what T3 Code publishes.

### Thread links

T3 Code sets `T3CODE_THREAD_ID` in the agent shell. Then `park`, `journal` and `handoff` add a `Ref:` line with the thread link:

```text
https://app.t3.codes/threads/<environment>/<thread>
```

- The environment id comes from `~/.t3/userdata/environment-id`, or from `$T3CODE_HOME/userdata` when that variable is set. If the file is missing, Mental writes no link.
- The link opens only for someone connected to that machine.
- `mental brief` shows the link under the last hop.
- Your own copies keep the link: the journal and `mental backup`.
- `mental handoff --share` drops the link from the pack. A teammate cannot open it, and it names your machine.

### Resume link

When T3 Code has run on this machine, `mental brief` adds a `T3` line (`t3.resumeLink` in JSON). The link opens a T3 Code draft in your newest project for that repository. The draft tells the agent to run `mental brief --json` first.

The link never sends the draft. It carries no Mental text, because the browser sends the link to app.t3.codes.

### Projects with several repositories

A T3 Code project folder can hold several repositories without being one itself. In that folder, `mental where` lists them under `repos:` (`childRepos` in JSON) and names the personal store. Run Mental from inside the repository you change.

### Moving a thread to another machine

Mental data stays on the machine that ran the CLI. To move a thread:

1. Ask the agent to park. Park stops the focused time clock. Otherwise the clock keeps running on the old machine.
2. To bring the history along, run `mental backup --out` on the old machine.
3. Choose **Continue on another machine**.
4. If you made a backup, run `mental restore --from` on the new machine.
5. On the new machine, start with `mental brief`.

A move from the thread menu skips the agent, so nothing parks. The clock on the old machine keeps running. After two hours with no [heartbeat](./why.md#heartbeat "A quick read of where this repo stands: next step, last outcome, git, open items."), `mental track` on that machine marks the clock stale. Stop it there with `mental track stop --billable suggested`. That bills only up to the last activity. See [Time tracking](./track.md).

### MCP

When T3 Code has run on this machine, `mental install --mcp` and `mental option mcp on` also add `mental serve` to `~/.t3/userdata/settings.json`. T3 Code then gives it to every agent it runs.

- Mental changes only its own `mcpServers.mental` entry.
- Mental replaces the file in one step, so T3 Code never reads a half-written file.
- If the file is not valid JSON, Mental leaves it alone and reports it as skipped.
- `mental option mcp off` and `mental uninstall` remove the entry.

Agents that can run a shell do not need MCP.

### A daily brief in T3 Code

Scheduled tasks need no Mental change.

1. Open **Settings → Scheduled tasks**.
2. Add a task for the project with a fixed time, for example 09:00 on weekdays.
3. Choose **One thread (fresh session each run)**.
4. Use this prompt:

```text
Run `mental heartbeat --json` in this repository. List what needs me, what is aging, and the resume step. Do not change files.
```

## Which install does what

| You want | What you install |
| --- | --- |
| Agents follow the skill | `mental install` (and the host plugin, if you use one) |
| A panel inside Claude | Claude plugin, which includes the mod |
| A sidebar in Cursor | The `cursor-ext` `.vsix` |
| Tool calls without a shell | `mental serve` or `mental install --mcp` (default off) |

The page those panels open: [Dashboard](./dashboard.md).

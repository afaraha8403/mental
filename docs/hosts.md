# Host UIs

Two host surfaces call the CLI. The Claude Code mod draws a panel inside Claude. The Cursor extension draws the dashboard in the activity bar. Neither one writes Mental files. Park and Hand off ask the agent to write through the skill.

Install the CLI first: `npm i -g @balacode/mental`, then `mental install`. Plugin steps for each host: [Install](./install.md).

## Claude Code mod

The mod ships with the Claude plugin. It needs Claude Code **2.1.287** or newer. Older builds ignore the mod. The skill and the rule still work.

Open it with `/mental`. On Claude Desktop, click the **Mental** button in the prompt footer. Desktop shows the panel in the **Code** tab for local sessions. It does not show it for WSL or cloud sessions. Check the version with `/status`.

The panel reads `mental heartbeat --json --passive`. `--passive` does not ping a running time clock. When the Desktop pane is open it also reads `mental brief --json --hops 8`. Browse uses `mental list` and `mental show`.

**Park** and **Hand off** send a prompt. The agent records the hop through the skill. **Hide** removes a concern from the footer only. The item stays in Mental.

The Dashboard card starts `mental dashboard --idle-exit 30` when no server is answering, then opens `http://localhost:<port>/#/today?p=<project>`. The host name is `localhost`. Claude Desktop does not open a bare `127.0.0.1` link.

`mental doctor` reports `claude-panel` with the Claude Code version it found on PATH. Claude Desktop bundles its own Claude. Use `/status` there.

Typography props need **2.1.299** or newer. Older mods still draw. They skip those props.

This is not MCP. The root plugin does not start `mental serve`. Codex and other host panels are not this mod.

## Cursor sidebar

The sidebar is a VS Code extension in `cursor-ext/`. It is not the Cursor plugin. The plugin copies the skill and the rule. The extension draws UI.

Install the packaged `.vsix` with **Extensions: Install from VSIX**. It is not part of `npm i -g @balacode/mental`. The view shells the `mental` binary on PATH. Set `mental.cliPath` if that binary is somewhere else. On Windows the default command is `mental.cmd`.

The activity-bar view embeds the dashboard Today page for the first workspace folder (`?embed=1`). If no dashboard answers, the extension starts one with `--no-open --idle-exit 30` and finds it through `~/.mental/dashboard.json`.

| Command | What it does |
| --- | --- |
| Park this session | Copies the park prompt and opens a new agent chat |
| Hand off this session | Copies the handoff prompt and opens a new agent chat |
| Refresh | Reloads the sidebar and the status item |
| Open the dashboard in the browser | Opens the live page |
| Stop the dashboard | Stops the server named in `dashboard.json` |

Cursor has no supported way for an extension to type into its chat. Paste the clipboard prompt and send it. The extension does not write the journal itself.

A status item shows how many items need you. Its tooltip has the resume line.

## T3 Code

T3 Code runs Claude, Codex, and other agents in one desktop app. Mental needs no T3 plugin. Agents run the CLI through the skill, and Mental reads what T3 Code publishes.

**Thread links.** T3 Code sets `T3CODE_THREAD_ID` in the agent shell. `park`, `journal`, and `handoff` then add a `Ref:` line with the thread link, `https://app.t3.codes/threads/<environment>/<thread>`. The environment id comes from `~/.t3/userdata/environment-id` (or `$T3CODE_HOME/userdata`). If that file is missing, Mental writes no link. The link opens only for someone connected to that machine. `mental brief` shows it under the last hop. Your own copies keep the link: the journal and `mental backup`. `mental handoff --share` drops it from the pack, because a teammate cannot open it and it names your machine.

**Resume link.** When T3 Code has run on this machine, `mental brief` adds a `T3` line (`t3.resumeLink` in JSON). The link opens a T3 Code draft in your newest project for that repository. The draft tells the agent to run `mental brief --json` first. The link never sends the draft, and it carries no Mental text, because the browser sends it to app.t3.codes.

**Projects with several repositories.** A T3 Code project folder can hold several repositories without being one. In that folder, `mental where` lists them under `repos:` (`childRepos` in JSON) and names the personal store. Run Mental from inside the repository you change.

**Moving a thread to another machine.** Mental data stays on the machine that ran the CLI. Before you choose **Continue on another machine**, ask the agent to park. Park stops the focused time clock, which otherwise keeps running on the old machine. To bring the history along, use `mental backup --out` and `mental restore --from`. On the new machine, start with `mental brief`. A move from the thread menu skips the agent, so nothing parks. The clock on the old machine then keeps running. After two hours without a heartbeat, `mental track` on that machine flags it stale. Stop it there with `mental track stop --billable suggested`, which bills only up to the last activity.

**MCP.** `mental install --mcp` and `mental option mcp on` also add `mental serve` to `~/.t3/userdata/settings.json` when T3 Code has run on this machine. T3 Code then gives it to every agent it runs. Mental changes only its own `mcpServers.mental` entry and replaces the file in one step. If the file is not valid JSON, Mental leaves it alone and reports it as skipped. `option mcp off` and `mental uninstall` remove the entry. Agents that can run a shell do not need MCP.

**A daily brief in T3 Code.** Scheduled tasks need no Mental change. In **Settings → Scheduled tasks**, add a task for the project with a fixed time, for example 09:00 on weekdays. Choose **One thread (fresh session each run)**. Use this prompt:

```text
Run `mental heartbeat --json` in this repository. List what needs me, what is aging, and the resume step. Do not change files.
```

## Three different installs

| You want | What you install |
| --- | --- |
| Agents follow the skill | `mental install` (and the host plugin, if you use one) |
| A panel inside Claude | Claude plugin, which includes the mod |
| A sidebar in Cursor | The `cursor-ext` `.vsix` |
| Tool calls without a shell | `mental serve` or `mental install --mcp` (default off) |

The page those panels open: [Dashboard](./dashboard.md).

# T3 Code

T3 Code runs agents such as Claude Code and Codex, which keep their own Mental setup. Mental adds T3 thread links, resume links, and T3 MCP configuration on top.

## Set up

You need no extra CLI setup for T3 Code itself. Install Mental and set up the agent you run inside T3 Code, such as [Claude Code and Desktop](claude-code.md) or [Codex](codex.md).

If you want MCP inside T3 Code, run:

```bash
mental option mcp on
```

When `~/.t3/userdata` (or `$T3CODE_HOME/userdata`) exists, Mental updates `settings.json` in that folder atomically to add `mcpServers.mental`.

## Check that it works

Park a session inside a T3 Code thread in `acme/shop`, then run:

```bash
mental brief
```

Look for a `T3` resume link near the top and a `ref https://app.t3.codes/threads/...` line under the latest [hop](../glossary.md#hop).

## What you see

### Thread links

When `T3CODE_THREAD_ID` is valid and `userdata/environment-id` contains a UUID, `park`, `journal`, and `handoff` attach `Ref: https://app.t3.codes/threads/<environment>/<thread>`. The link stays in your local journal and backups. Mental removes automatic references from `handoff --share` and [sync](../pro/sync.md). Links you put in the body can still travel.

### Resume links

When the T3 Code `userdata` folder exists, `mental brief` prints a `T3` link. Clicking it opens a draft asking the agent to run `mental brief --json`. The link can include the repository name or URL, but not the text of your records.

### Multi-repository workspaces

Running `mental where` in a folder holding several repositories lists up to 16 child repositories. Change into one repository before running Mental commands.

### Scheduled daily briefs

In T3 Code, open **Settings → Scheduled tasks**, pick `acme/shop`, and set a schedule. Choose **One thread** with a fresh session each run, and ask it to run `mental brief --json`.

### Moving to another computer

Park the thread before switching computers so [Track](../track.md) stops the focused clock. If you already moved, run `mental track stop --billable suggested` on the old computer to limit billing to the last recorded activity. Move your records with [How sync works](../pro/sync.md) or [Back up and move](../backup.md).

## What to say to the agent

- `Where did I leave off?` loads the current [heartbeat](../glossary.md#heartbeat) for `acme/shop`.
- `Park this thread so I can continue on my desktop.` stops the focused clock and records the thread link and [resume](../glossary.md#resume) line.

## Turn off or remove

Run `mental option mcp off` or `mental uninstall` to remove `mcpServers.mental` from `~/.t3/userdata/settings.json`.

## Limits

T3 Code has no Mental panel and no `mental doctor` check.

Thread links open only for someone connected to the computer whose `environment-id` recorded them.

If `~/.t3/userdata/settings.json` does not hold a valid JSON object, `mental option mcp on` skips it instead of overwriting it. Track treats recognized T3 messages from other agents as notifications rather than your prompts.

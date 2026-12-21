# Dashboard

Text in a terminal is hard to scan when you want to see a whole project at once. `mental dashboard` opens a read-only page on your own machine that shows your projects in a browser.

The page shows the same [journal](./why.md#journal "A dated Markdown file. Each hop adds one section with what changed and the next step."), [attention items](./why.md#attention-item "One saved loose end, with a kind and a status (open, later or resolved).") and [decisions](./why.md#decision "A choice that limits later work, saved with the reason for it.") as the CLI. It does not write them.

## Quick start

```bash
mental dashboard
```

Your browser opens `http://127.0.0.1:3847/`. The command keeps running in the foreground. Press Ctrl-C to stop it.

More ways to start it:

```bash
mental dashboard --no-open
mental dashboard --port 3848 --no-open
mental dashboard --idle-exit 30
```

## How it works

One server covers every project. The page picks a project with `?p=` in the URL hash. You move between views with the sidebar or with keys.

The page is read-only. To change something, you copy a CLI command from the page and run it in a terminal. Your AI coding agent (the assistant that edits code for you) still uses `mental … --json`. The dashboard is for you.

## Views

| View | Hash | Keys | What you see |
| --- | --- | --- | --- |
| Today | `#/today` | `g` then `t` | Where you left off |
| Attention | `#/attention` | `g` then `a` | Open [residue](./why.md#residue "Loose ends that are not finished, such as a concern or a result nobody has checked.") |
| Library | `#/library` | `g` then `l` | Journals, decisions, notes |
| Decisions | `#/decisions` | `g` then `d` | Decisions |
| Map | `#/map` | `g` then `m` | How files link |
| Sit-downs | `#/sitdowns` | `g` then `s` | Time tracking, only when Track is on |
| All projects | `#/projects` | `g` then `p` | Every bound project |

Sit-downs stays hidden until you run `mental option track on`. A sit-down is an older name for an [interval](./why.md#interval "One run of the Track clock, from start to stop."). See [Time tracking](./track.md). The dashboard never refreshes a running clock.

Other keys:

| Key | What it does |
| --- | --- |
| `?` | Shows the keyboard shortcuts |
| `/` | Focuses the search field of the view, or opens the command palette |
| `r` | Reloads the data |

## Resolve an item

The page does not send a write. An action that looks like a resolve copies a CLI command to the clipboard, for example:

```bash
mental attention --title … --status resolved --via dashboard --json
```

Paste that command into a terminal and run it.

## Embed and the sample on the site

`?embed=1` hides the outer frame of the page. The Cursor sidebar uses it.

The sample on [getmental.dev](https://getmental.dev/demo/index.html#/today) uses the same UI with fixed sample data. It does not show your files.

## Reference

### Flags

| Flag | What it does |
| --- | --- |
| `--port` | Port on `127.0.0.1`. Default `3847`. |
| `--no-open` | Print the URL. Do not open a browser. |
| `--idle-exit` | Exit after this many minutes with no requests. Use this for a detached launch. |
| `--json` | Print the address as JSON. |

### When the port is busy

- If `3847` is busy and you did not pass `--port`, Mental picks a free port and prints it.
- If you pass `--port` and that port is busy, Mental exits with an error. Free the port, or pass `--port 0` for a free port.

### Read only and local only

- The server accepts GET and HEAD. Any other method gets `405`.
- It listens on `127.0.0.1` and `::1` only.
- It refuses a request whose `Host` is not a loopback address.
- It does not send CORS headers.

### The port file

While the server runs, it records `{ port, pid, url, startedAt }` in `~/.mental/dashboard.json`. The Claude panel and the Cursor sidebar read that file to find the port.

Command list: [CLI reference](./cli.md). Host panels that open this page: [Host UIs](./hosts.md).

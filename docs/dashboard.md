# The local dashboard

Browse your decisions, loose ends, notes, and journal across projects in your browser. The dashboard runs on your computer only and does not edit your records.

## Open and stop the dashboard

Run `mental dashboard` inside any repository or folder:

```bash
mental dashboard
```

```text
Mental dashboard http://127.0.0.1:3847/
Ctrl-C to stop.
```

Mental tries to open the printed address in your default browser. The command stays in the foreground. Press `Ctrl-C` in the terminal to stop it.

If another program uses port `3847` and you did not pass `--port`, Mental picks a free port and prints the new address. If you pass `--port` and that port is busy, the command stops with an error. Pass `--port 0` to ask for any free port.

| Flag | What it does |
| --- | --- |
| `--port <n>` | Listen on a specific port (use `0` for any free port) |
| `--no-open` | Print the address without opening a browser |
| `--idle-exit <minutes>` | Stop after that many minutes with no page requests |
| `--json` | Print the server address and port as JSON |

> [!NOTE]
> The dashboard listens on `127.0.0.1` and, when available, `::1`. It allows only `GET` and `HEAD`, rejects non-loopback `Host` headers and sends no CORS headers. It requires no login, so other users and programs on the same computer can read your records while it runs.

## Walk through the views

Move between views with the left icon rail or with two-key shortcuts starting with `g`.

### Today

Press `g` then `t` to see where work stands right now.

![The Today view showing the checkout resume line, git commits, four attention lanes, guardrails, and 30-day activity.](../website/public/docs/dashboard-today-light.webp)

The top card shows your resume line, the branch, recent commits, and buttons to open the journal or copy the resume line. Below it sit **Since you last looked** and four lanes: **Needs your eyes**, **In the air**, **Unsettled**, and **Later** (up to 6 cards each). **Guardrails** and 30-day journal **Activity** sit below the lanes. **Needs your eyes** and **In the air** omit attention items aged 7 days or more. **In the air** also omits standing directions.

### Attention

Press `g` then `a` to filter loose ends by status, age, tag, text, or kind.

![The Attention view showing open items grouped by kind with status, age, tag, and kind filters.](../website/public/docs/dashboard-attention-light.webp)

Items open for 7 days or longer collect in a folded **Aging** section. That section includes checkboxes and a **Copy resolve commands** button, which copies ready-to-run `mental attention` commands to resolve selected items in your terminal. Items of kind `direction` sit in a folded **Directions** section.

### Decisions

Press `g` then `d` to review choices that shape the project.

![The Decisions view showing settled decisions for the shop project grouped by month.](../website/public/docs/dashboard-decisions-light.webp)

Open and deferred choices sit at the top under **Unsettled**. Settled choices follow under **Decided**, grouped by month. When a project has superseded decisions, a switch appears so you can show or hide them.

### Library

Press `g` then `l` to browse every decision, attention item, note, and journal in the project.

![The Library view showing the search box, type, status, and tag filters, and matching records grouped by date.](../website/public/docs/dashboard-library-light.webp)

Use the left sidebar to narrow by type, status, or tag. Search from the top box once you type at least 2 characters. The list loads 150 rows at a time and offers **Show more** at the bottom.

### Map

Press `g` then `m` to see how files link together.

![The Map view showing shop records clustered into topic bubbles with Graph, Organic, and Tree layouts.](../website/public/docs/dashboard-map-light.webp)

Map plots up to 400 files in **Graph**, **Organic**, or **Tree** layout. Bubbles cluster files by tag, or by type when a file has no tags. Hover to highlight links, click a bubble to zoom in, and click a dot to open that record.

### Sit-downs and All projects

- **Sit-downs** (`g` then `s`) appears in the left rail only when [time tracking](track.md) is on for the project.
- **All projects** (`g` then `p`) shows one card per project on this computer. Sort cards by recent activity, open attention count, or name.
- Switching to a project other than the one where you started the dashboard adds `?p=<id>` to the address hash so you can bookmark that project.

## Read one record in the side panel

Click any card, row, or map dot to open the side panel on the right. The panel shows the full Markdown text plus buttons to copy the path, copy Markdown, or pin the record. Below the text sit a **Why** link for its git anchor, **Linked from** backlinks, and up to 6 records that share a tag. Press `Backspace` to step back to the previous record in the panel, or `Esc` to close it.

## Keyboard shortcuts and refresh

| Key | Action |
| --- | --- |
| `Ctrl K` / `⌘K` | Open the command palette to jump to a project or record |
| `/` | Focus the search box |
| `g` then `t`, `a`, `d`, `l`, `m`, `s`, `p` | Jump to Today, Attention, Decisions, Library, Map, Sit-downs, or All projects |
| `r` | Reload data from disk |
| `?` | Show all keyboard shortcuts |
| `Backspace` | Step back in the side panel |
| `Esc` | Close the side panel or dialog |

The dashboard does not poll in the background. When you return to the browser tab and the page data is more than 30 seconds old, it reloads on its own.

If the home folder is writable, Mental saves the port and address in `~/.mental/dashboard.json`. It removes the file on a normal shutdown.

## Where to go next

- [Find what you wrote](search.md): search, list, and trace records from the terminal.
- [A working day](daily.md): record decisions, park work, and hand off from the CLI or an agent.
- [Track your time](track.md): turn on time tracking to unlock the **Sit-downs** view.
- [The web app](pro/app.md): browse synced repositories and team records in Mental Pro.

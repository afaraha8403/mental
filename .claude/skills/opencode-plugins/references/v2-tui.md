# OpenCode v2 TUI (CLI) plugins

Source: `https://opencode.ai/docs/build/plugins/cli` (the old `opencode.ai/v2/docs/...` URL redirects there). Checked 2026-12-16. A TUI plugin is the `./tui` part of a plugin package. Terminal only, no MCP. For OpenCode Desktop, see the GUI part: `https://opencode.ai/docs/build/plugins/gui`.

```tsx
import { Plugin } from "@opencode/plugin/tui";

export default Plugin.define({
  id: "acme-tui",
  setup(context) {
    // register commands, routes, dialogs
  },
});
```

The import resolves at runtime; do not use an absolute path.

## Context

| Member | Purpose |
| --- | --- |
| `options`, `app` (`version`, `channel`), `location` | Config and environment |
| `client` | Generated client; can reach a remote server |
| `renderer`, `theme` | OpenTUI renderer and theme |
| `data.*` | Session, project, shell and location data: `list`, `get`, `sync`, `invalidate`. Events via `data.on` and `data.listen`, each returning an unsubscribe function |
| `attention.notify` | Draw the user's attention |
| `markdown.registerCodeBlockRenderer` | Custom code-block rendering |
| `keymap.layer` | Commands with `id`, `title`, `bind`, `palette`, `slash`; mode push/pop; dispatch. The layer factory must be pure |
| `storage.store`, `storage.memory` | Durable JSON synced across TUI instances, or in-memory |
| `ui.dialog` | `alert`, `confirm`, `prompt`, `select` (with `search` and `actions`), custom JSX via `show`, `set`, `clear` |
| `ui.toast.show` | Toasts |
| `ui.router` | `register` and `navigate` routes |
| `ui.tabs` | Tabs |

A Solid/OpenTUI JSX `usePlugin()` hook is available for components.

## Slots

`context.ui.slot({ <placement>: "<slot>", render })` inserts or replaces JSX. Placements: `prepend`, `append`, `before`, `after`, `replace`. Slots: `app`, `home.footer`, `home.footer.status`, `prompt.footer`, `prompt.footer.status`, `prompt.footer.file`, `session.composer.top`, `sidebar.content`, `sidebar.footer`. A `session.panel` contribution adds a session panel that a command opens.

## Rules

- Do not bind `ctrl+n` or `ctrl+p` inside dialogs.
- Return or call every unsubscribe function you receive.
- The TUI loads the `./tui` parts of the plugins its server loads from `opencode.json(c)`. A TUI-only package goes in `cli.json` under `plugins` and stays active against remote servers.
- Publish: export `./tui`; add `@opentui/core`, `@opentui/solid` and `solid-js` as peers when the plugin renders JSX.
- Discovery: `.opencode/plugins/` and `~/.config/opencode/plugins/`. A folder without `package.json` exports uses a root `tui.ts`, `tui.tsx` or `tui.js`.

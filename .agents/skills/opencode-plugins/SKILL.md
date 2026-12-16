---
name: opencode-plugins
description: >-
  Build OpenCode plugins and UI extensions without MCP: v1 hook plugins
  (@opencode-ai/plugin, config key plugin), v2 Plugin.define server plugins
  (@opencode/plugin, config key plugins), v2 TUI/CLI plugins
  (@opencode/plugin/tui, dialogs, keymap, routes, slots, toasts), the
  experimental v2 GUI part for OpenCode Desktop (@opencode/plugin/gui),
  discovery paths, the V1 to V2 migration, and npm distribution. Use when the
  user wants an OpenCode plugin, mod, TUI or desktop customization, or asks
  whether OpenCode has a UI extension mechanism.
license: MIT
compatibility: Needs OpenCode. Two doc generations exist (v2 is now the default at opencode.ai/docs; v1 moved to opencode.ai/v1/docs); V1 plugin code must be ported to run on V2, so confirm which the user runs before writing code.
metadata:
  author: Ali Farahat
  tags: opencode,plugins,tui,hooks,npm
  verified-against: opencode.ai/docs/plugins, opencode.ai/docs/build/plugins (server, cli, gui, migrate-v1) and opencode.ai/v1/docs/plugins (checked 2026-12-16)
when_to_use: |
  USE WHEN:
  - The user wants an OpenCode plugin, hook, custom tool, command, or TUI
    dialog/route/keybinding, a desktop panel or settings page, or asks if
    OpenCode has "mods" or UI.
  - They mention Plugin.define, @opencode/plugin, @opencode-ai/plugin,
    .opencode/plugins, cli.json, or migrating a V1 plugin.

  DO NOT USE WHEN:
  - The task is Mental's own release: use publishing-mental-to-stores.
  - The task is Claude, Codex, Copilot or Cursor UI: use that skill.
---

# OpenCode plugins and TUI extensions

**Desktop UI is now documented, but experimental.** A v2 plugin package has up to four parts: server (`.`), TUI (`./tui`), GUI (`./gui-experimental`) and RPC (`./rpc`) (`https://opencode.ai/docs/build/plugins`). The GUI part uses `@opencode/plugin/gui` and adds panels, commands, settings pages, slots and native integrations to OpenCode Desktop (`https://opencode.ai/docs/build/plugins/gui`). Its export name says `experimental`, so treat the API as unstable. OpenCode Desktop loads GUI parts only from plugins in the global `opencode.json(c)`. None of the parts needs MCP. This skill covers server and TUI plugins in depth; for a GUI part, read the GUI page first.

## First: which generation?

| | v1 | v2 |
| --- | --- | --- |
| Docs | `opencode.ai/v1/docs/plugins/` | `opencode.ai/docs/plugins/` (config), `opencode.ai/docs/build/plugins` (build) |
| Package | `@opencode-ai/plugin` | `@opencode/plugin` (TUI: `@opencode/plugin/tui`) |
| Shape | `export const X: Plugin = async (ctx) => hooks` | `export default Plugin.define({ id, async setup(ctx) { return cleanup } })` |
| Config key | `plugin` | `plugins` |

V1 implementation code **must be ported** to V2; the config can be normalized automatically, the code cannot (`https://opencode.ai/docs/build/plugins/migrate-v1`). Ask or check the user's version, then follow one generation only. Details: [references/v1-hooks.md](references/v1-hooks.md), [references/v2-server.md](references/v2-server.md), [references/v2-tui.md](references/v2-tui.md), [references/migrate-and-publish.md](references/migrate-and-publish.md).

## Requirements (v2)

1. A stable `id` on every plugin. Storage is scoped by it.
2. Default export from `Plugin.define`.
3. Return a cleanup function from `setup` instead of a `dispose` hook.
4. Published plugins depend on a compatible `@opencode/plugin` range.
5. No Bun `$` shell helper; v2 removed it. Import and manage your own process API.
6. Configured local paths must be directories; a path to a single file is skipped.

## Where plugins load

- v2 auto-discovery: direct `.ts`/`.js` files and immediate package folders in every `.opencode/plugins/` (also `.opencode/plugin/`), and the same layout in `~/.config/opencode/plugins/`. A `plugins/` folder beside a root `opencode.json(c)` is not discovered.
- A local plugin folder without `package.json` exports loads parts by file name at its root: `server` (else `index`), `tui`, `rpc` (`.ts`, `.tsx` or `.js`), and `gui-experimental.cjs` (or `.js`).
- v1 reads `.opencode/plugins/` and `~/.config/opencode/plugins/` (`https://opencode.ai/v1/docs/plugins/`).
- Config: one `plugins` entry in `opencode.json(c)` loads every part. A TUI-only package goes in `cli.json` under `plugins`. Entries are a package name (optionally `@version` or a range), a path, a `file://` URL, a Git spec, or `{ package, options }`.
- Disable: prefix an ID or wildcard with `-` in `plugins`; `*` matches every plugin, `.*` matches an ID prefix. The docs do not give the global `cli.json` path; do not assert one.
- CLI: `opencode plugin add|list|check|update|remove` manages global package plugins (`https://opencode.ai/docs/plugins/`).

## Workflow

1. Pick the generation and the surface (server or TUI).
2. Write `.opencode/plugins/<name>/index.ts` (or `tui.ts`).
3. Save. Changes under watched config folders reload automatically; if not, run `opencode service restart`. Exercise the feature.
4. For distribution, `npm publish` the package and list it in the user's config by name. Test the installed package, not only a linked copy.

## Safety

- Plugins run with the user's privileges. Never read or log environment secrets; do not forward prompts, tool inputs or files to remote servers without disclosure.
- `shell.env` and `permission` hooks can change what the agent may do. Keep them narrow and explainable.
- Do not bind `ctrl+n` or `ctrl+p` in dialogs; they are reserved for navigation.
- Keep `keymap.layer` factories pure.
- Do not `npm publish` or open an upstream PR without the user's explicit go-ahead this turn.

## Checklist

- [ ] Generation confirmed; config key matches (`plugin` vs `plugins`).
- [ ] Stable `id`; cleanup returned; every subscription unsubscribed.
- [ ] Dependency range on `@opencode/plugin` (v2) or `@opencode-ai/plugin` (v1).
- [ ] Tested in a project-local `.opencode/plugins/` before publishing.

## Anti-patterns

- Copying a V1 example into a V2 project.
- Building an MCP server to add a keybinding or dialog.
- Importing the plugin SDK by absolute path (TUI imports resolve at runtime).
- Leaving listeners registered without returning cleanup.

## Pointers

| Need | Where |
| --- | --- |
| V1 hooks, events, custom tools | [references/v1-hooks.md](references/v1-hooks.md) |
| V2 server `ctx` API | [references/v2-server.md](references/v2-server.md) |
| V2 TUI context, dialogs, keymap, routes, slots | [references/v2-tui.md](references/v2-tui.md) |
| V2 GUI part (OpenCode Desktop, experimental) | `https://opencode.ai/docs/build/plugins/gui` |
| Migration table and publishing | [references/migrate-and-publish.md](references/migrate-and-publish.md) |

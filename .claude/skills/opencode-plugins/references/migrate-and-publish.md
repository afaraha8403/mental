# Migrating V1 to V2 and publishing

Sources: `https://opencode.ai/docs/build/plugins/migrate-v1` and `https://opencode.ai/docs/build/plugins` (Publish). Checked 2026-12-16.

## Migration

1. Rename config key `plugin` to `plugins`; turn tuples into `{ package, options }`.
2. Replace `export const X: Plugin = async (ctx) => hooks` with `export default Plugin.define({ id, setup })`.
3. Map each V1 hook to its V2 domain API (the page has the full table; for example tool hooks become `ctx.tool.hook`).
4. Return a cleanup function from `setup` instead of a `dispose` hook.
5. Remove uses of the Bun `$` helper; import and manage the process API the plugin uses.
6. Move a configured single-file local plugin into a folder (`./plugin/local/index.ts`); V2 skips a path to a file.
7. Swap the dependency from `@opencode-ai/plugin` to `@opencode/plugin`.
8. Replace `ctx.catalog` calls with `ctx.provider` and `ctx.model`.

V1 code must be ported; nothing translates hooks automatically. During a support window, one package can default-export both: spread `Plugin.define({ id, setup })` and add a V1 `server()` function. V1 calls `server()`, V2 calls `setup()`. V1 object entrypoints need OpenCode 1.18.29 or newer.

## Publishing

- The build page has a Publish section: a published plugin is an npm package (`npm publish`) whose `exports` map the parts (`.`, `./tui`, `./gui-experimental`, `./rpc`) and that depends on `@opencode/plugin`. Users add its name to `plugins`, or run `opencode plugin add <name>`.
- Build the GUI bundle before publishing and list it in `files`.
- Test the installed package, not only a workspace-linked copy.
- The ecosystem page on opencode.ai says only to submit a PR to the opencode repo's docs. The exact process is unverified: read the repo's `CONTRIBUTING` first and do not open a PR without the user's go-ahead.
- The scoped name for Mental, if ever published, would reuse the existing npm package only if it ships a plugin entry. Mental today is a CLI and skill pack; it has no OpenCode plugin.

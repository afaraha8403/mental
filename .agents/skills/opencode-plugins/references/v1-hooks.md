# OpenCode v1 plugins

Source: `https://opencode.ai/v1/docs/plugins/` (moved from `opencode.ai/docs/plugins/`, which now documents v2; `opencode.ai/docs/en/plugins/` redirects to `opencode.ai/v1/docs/en/plugins/`). Checked 2026-12-16.

```ts
import type { Plugin } from "@opencode-ai/plugin";

export const Guard: Plugin = async ({ project, client, $, directory, worktree }) => ({
  "tool.execute.before": async (input, output) => {
    // inspect input.tool and output.args; throw to block
  },
});
```

- Context: `project`, `client`, `$` (Bun shell), `directory`, `worktree`.
- Config key: `plugin` (array) in `opencode.json`.
- Local files: `.opencode/plugins/` (project) and `~/.config/opencode/plugins/` (global), loaded at startup.
- npm packages are installed by Bun into `~/.cache/opencode/node_modules/`.
- Hooks and events: `tool.execute.before`, `tool.execute.after`, `shell.env`, `event`, `chat.*`, `permission.ask`, and more. List them from the live docs before use.
- Custom tools use a `tool` helper with Zod schemas.

Do not mix these APIs with v2.

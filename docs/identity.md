# Mental CLI identity

One repo can live in many folders: two clones, a git worktree, a fork. This page explains how Mental picks the [bundle](./why.md#bundle "Your Mental folder for one project, usually ~/.mental/projects/<id>/.") for each folder, so your records land in one place and two projects never mix.

## Quick start

```bash
mental where     # which bundle this folder uses (read-only)
mental remap     # list every binding on this machine
```

`mental where` reports the active bundle and its mode. It does **not** create an id. The first write (`status`, `journal`, `install`, …) creates it.

Two common fixes:

- This clone should use the bundle of another clone: run `mental link --to <uuid>`.
- This clone should have its own bundle: run `mental split`.

## How it works

### The id is a UUID, not a folder

Each bundle has a UUID. The [binding](./why.md#binding "The link from a git clone to its Mental folder, kept in ~/.mental/bindings.json.") from a git clone to that UUID lives in `~/.mental/bindings.json`. The folder path is not the id, so you can move or rename a clone.

The git origin is a hint. Mental treats the SSH and HTTPS forms as the same hint: `git@github.com:org/repo` and `https://github.com/org/repo.git` match. Because of this, two clones of the same origin share one bundle until you split them.

`mental remap`, `mental link` and `mental split` also write a `.mental-id` file with the UUID at the git root. Mental reads it as the first hint. Git must ignore this file. `mental doctor --fix-ignore` adds it to your global git excludes.

If several bindings share one origin and none matches this path, Mental does not guess. It stops and asks you to run `mental remap --to <id>`.

### How a bundle is chosen

Mental checks these places in order and uses the first match:

1. `MENTAL_DIR` (or `--dir`), if it is a directory → mode `env`
2. A `./.mental/` folder found by walking up, **with** the `.mental-local` marker → mode `local`
3. A git repo → `~/.mental/projects/<uuid>/` → mode `home`
4. Not a git repo → `~/.mental` → mode `personal`

The modes are exclusive. `status` and `search` never combine the personal tree with a project tree.

Until a write creates a UUID, `search`, `list` and `show` return nothing. They must not walk `~/.mental/projects`, the folder that holds every project bundle. A leftover `./.mental` also stays invisible until that write. For a view across all projects, use [pulse](./why.md#pulse "One short row per project, so you see all your repos at once.") (`mental pulse`).

### Forks, worktrees and monorepos

- **Fork.** A fork has a new origin, and its `upstream` matches an old origin. It does **not** inherit the old bundle silently. Run `mental remap` or `mental split`.
- **Git worktree.** A worktree shares the UUID of the main worktree.
- **Monorepo.** Mental binds the git root, not a package folder such as `packages/foo`.

### Leftover project `.mental/`

A leftover Balakit `./.mental` folder has no `.mental-local` marker. Mental imports it into `~/.mental/projects/<uuid>/` on the first **write**. It sorts the files onto the canonical [OKF](./why.md#okf "The file format Mental writes: plain Markdown files with a short YAML header.") paths and normalizes their frontmatter. Mental does not delete the leftover folder. After the import, `mental where` reports **home**, unless you ran `mental local`.

## Commands

| Situation | Command |
| --- | --- |
| This clone should use an existing UUID | `mental remap --to <uuid>` (`--from` does the same retarget) or `mental link --to <uuid>` |
| This clone should diverge | `mental split` (`--copy` keeps the OKF files) |
| List bindings | `mental remap` |
| Opt in to `./.mental` in this repo | `mental doctor --fix-ignore`, then `mental local` |
| Copy the home slice into `./.mental` | `mental local --import` |
| Same, and mark the binding `store=local` | `mental local --move` (`--delete-home` removes the home slice after the copy) |
| Carry this HOME to another PC | `mental backup --out <dir>`, then `mental restore --from <dir>` on the other machine |
| Disaster: replace the packed slices only | `mental restore --from <dir> --replace --confirm REPLACE` |

## Privacy

This page follows the same contract as the [Privacy table in the README](../README.md#privacy).

- The core CLI, the skill, MCP (stdio), the dashboard (loopback), hooks and time tracking send nothing.
- The update check sends the package name to npm, unless you set `MENTAL_SKIP_UPDATE_CHECK=1`.
- A [decision model](./why.md#decision-model "An optional AI model, with your own key, that improves search and suggestions.") sends redacted text, and only after you set a key.
- Free Mental has no account, no telemetry and no Mental server.
- The optional [Mental Pro preview](./pro.md) sends the records of linked projects to `app.getmental.dev`, only after `mental login`. `mental logout` turns it off.
- Keys stay in `~/.mental/config.json` with mode 0600. On Windows that mode does nothing, so Mental sets an owner-only ACL when `icacls` is available.
- `mental doctor --json` repeats the table as `network`.

Rules for your data on disk:

- The default store is `~/.mental/`. Never commit it.
- A project `.mental/` folder is opt-in, and git must ignore it (`mental doctor --fix-ignore`).
- Agents must not edit `.gitignore`.
- Writes redact obvious credentials before they reach the disk. `--no-redact` turns this off, and Mental records each use in the file (`redact: false`).
- Uninstall does not delete OKF files unless you type `DELETE`.
- Do not live-sync `~/.mental` with Syncthing, Dropbox or iCloud. Use `mental backup` and `mental restore`.

## On-disk shape

```text
~/.mental/
  bindings.json
  config.json          # decision-model keys when you opt in
  dashboard.json       # port file while `mental dashboard` is running
  projects/<uuid>/
    journal/YYYY-MM-DD.md
    decisions/
    attention/
    notes/
    status/current.md
```

The search cache can be rebuilt at any time. It is never the [source of truth](./why.md#source-of-truth "The Markdown files are the record; Mental can rebuild everything else from them."):

```text
${XDG_CACHE_HOME:-~/.cache}/mental/<uuid>.index-v7.sqlite
```

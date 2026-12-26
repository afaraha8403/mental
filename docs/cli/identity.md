# Identity and backup commands

These commands bind git clones to project folders, switch to local storage, and back up, restore, or import history. See [CLI commands](../cli.md) for global flags and exit codes.

## local

Switch the current repository from `~/.mental` to a repository-local `./.mental` folder. Use it when you want Mental files to live inside the repository folder instead of your home directory.

<!-- cli:local -->
```text
mental local
```

| Flag | What it does |
| --- | --- |
| `--import` | Copy the records of this project from ~/.mental into ./.mental |
| `--move` | Does the same as `--import` |
| `--delete-home` | With `--move`: delete the records in ~/.mental too. Do not use it when ./.mental already exists: nothing is copied then |
<!-- /cli -->

```bash
mental local --import
```

```text
created /home/ada/code/shop/.mental
copied attention, decisions, index.md, journal, notes, time.sqlite
```

- Git must ignore `./.mental/`. Plain `mental local` uses that folder without copying home records. It keeps files already there.
- On the first switch, `--import` and `--move` copy the same records into `./.mental`. Neither copies them again once local mode is active.
- [`backup`](#backup), [`restore`](#restore), [`import`](#import), and [`handoff --share`](daily.md#handoff) use the home folder, not `./.mental`. Back up the local folder separately.

> [!WARNING]
> Do not run `mental local --move --delete-home` after an earlier `mental local`. When local mode is active, the command deletes your home project folder without copying anything from it.

See [Repositories and clones](../identity.md).

## remap

Bind the current clone to an existing project UUID. Use it after renaming a remote or when opening a fork before running [`mental split`](#split).

<!-- cli:remap -->
```text
mental remap
```

| Flag | What it does |
| --- | --- |
| `--to <value>` | Full id of the project that this clone must use |
| `--from <value>` | Same as `--to` |
<!-- /cli -->

```bash
mental remap --to 6d454525-790f-4163-8b5c-93fae4d2f7fc
```

```text
this clone → 6d454525-790f-4163-8b5c-93fae4d2f7fc
```

- `--to <uuid>` and `--from <uuid>` do the same thing. Both require a full project UUID, not a short prefix or project name.

See [Repositories and clones](../identity.md).

## split

Give the current clone its own new project UUID so it stops sharing history with the original repository.

<!-- cli:split -->
```text
mental split
```

| Flag | What it does |
| --- | --- |
| `--copy` | Take a copy of the records along (default: start empty) |
<!-- /cli -->

```bash
mental split
```

```text
split 6d454525-790f-4163-8b5c-93fae4d2f7fc → 60288af6-2bf2-4c04-a814-92ce8e3c7ab1
```

- By default, `split` starts the new project empty. Pass `--copy` to copy existing records into the new project.
- On an unresolved fork, `split` fails until you bind the clone first with `mental remap --from <uuid>`.

See [Repositories and clones](../identity.md).

## new

Alias of [`mental split`](#split). Creates a new project UUID for the current clone, optionally copying existing records.

<!-- cli:new -->
```text
mental new
```

| Flag | What it does |
| --- | --- |
| `--copy` | Take a copy of the records along (default: start empty) |
<!-- /cli -->

```bash
mental new --copy
```

```text
split 60288af6-2bf2-4c04-a814-92ce8e3c7ab1 → eab6c5b5-777e-4b39-993a-1b4c2d8f0931 (copied OKF)
```

See [Repositories and clones](../identity.md).

## link

Bind the current clone to an existing project UUID so two clones or worktrees share one project folder.

<!-- cli:link -->
```text
mental link --to <id>
```

| Flag | What it does |
| --- | --- |
| `--to <value>` | Required. Full id of the project that this clone must use |
<!-- /cli -->

```bash
mental link --to 6d454525-790f-4163-8b5c-93fae4d2f7fc
```

```text
this clone → 6d454525-790f-4163-8b5c-93fae4d2f7fc
```

- `--to` requires a full project UUID, not a short prefix or project name.

See [Repositories and clones](../identity.md).

## backup

Copy your home projects, personal records, and conflict copies into a backup folder outside git worktrees and `~/.mental`.

This example uses Ada's original project before the switch to local storage or the split.

<!-- cli:backup -->
```text
mental backup --out <dir>
```

| Flag | What it does |
| --- | --- |
| `--out <value>` | Required. Directory outside any git worktree |
<!-- /cli -->

```bash
mental backup --out ~/backups/mental-2026-12-26
```

```text
backup 1 slice(s) (5 files) → /home/ada/backups/mental-2026-12-26
```

- Use a new or empty folder. Reusing a Mental backup folder replaces the previous backup.
- For a local project, `backup` counts files in the home copy, which can be empty or out of date.
- `backup` excludes `./.mental`, Mental Track hours, configuration and model keys, and Mental Pro login tokens.

See [Back up and move](../backup.md).

## restore

Restore projects from a folder created by [`mental backup`](#backup), merging by default or replacing packed projects.

<!-- cli:restore -->
```text
mental restore --from <dir> [--dry-run]
```

| Flag | What it does |
| --- | --- |
| `--from <value>` | Required. Backup directory from mental backup `--out` |
| `--dry-run` | Preview what would be adopted, merged or removed; writes nothing |
| `--replace` | Replace packed slices only (requires `--confirm` REPLACE) |
| `--confirm <value>` | Must be REPLACE with `--replace` |
<!-- /cli -->

```bash
mental restore --from ~/backups/mental-2026-12-26 --dry-run
```

```text
restore preview (nothing written) <- /home/ada/backups/mental-2026-12-26
  6d454525  merged  0 new/newer, 5 kept (yours is newer)
```

- By default, `restore` keeps the newer version of each decision, note, or attention item. On a tie, your copy wins. Mental appends missing journal sections, which can change your resume line.
- `--replace` replaces records in the packed projects and the personal folder if present. It keeps conflict copies. Pass `--confirm REPLACE` unless you use `--dry-run`.
- After restoring a project synced with Mental Pro, previously deleted files stay held until you run [`mental sync --keep-restored`](pro.md#sync) or [`mental sync --accept-deletes`](pro.md#sync).

See [Back up and move](../backup.md).

## import

Import a single-project pack created by [`mental handoff --share`](daily.md#handoff) into the matching project on this computer.

<!-- cli:import -->
```text
mental import <dir>
```

| Flag | What it does |
| --- | --- |
| `--allow-secrets` | Merge even if a credential shape is present |
<!-- /cli -->

```bash
mental import ~/transfers/shop-share
```

```text
imported 5 file(s) into fa320930-ba6c-444b-9ad8-fa9b2bf1cf70
```

- `import` uses the first binding that matches the pack's git origin, not necessarily the current clone. In a fresh clone, run [`mental status`](lookup.md#status) before `mental import` to create a binding.
- `import` refuses packs containing credential shapes unless you pass `--allow-secrets`.

See [Back up and move](../backup.md).

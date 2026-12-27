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
| `--delete-home` | With `--move`: also delete the records in ~/.mental, when all of them arrived and no other clone uses them |
<!-- /cli -->

```bash
mental local --import
```

```text
created /home/ada/code/shop/.mental
copied 5 file(s)
```

- Git must ignore `./.mental/`. Plain `mental local` uses that folder without copying home records. It keeps files already there.
- `--import` and `--move` copy the home records into `./.mental`, also when local mode is already active. They never overwrite a record that is there. JSON names the records that differ in `differs`.
- `--move --delete-home` deletes the home copy only when every record and every hour has arrived and no other clone uses it. JSON names such clones in `usedBy`, and `purged` is the deleted folder or `null`.
- [`backup`](#backup), [`restore`](#restore), [`import`](#import), and [`handoff --share`](daily.md#handoff) include `./.mental`.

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
| `--copy` | Take a copy of the records along, without the hours (default: start empty) |
<!-- /cli -->

```bash
mental split
```

```text
split 6d454525-790f-4163-8b5c-93fae4d2f7fc → 60288af6-2bf2-4c04-a814-92ce8e3c7ab1
```

- By default, `split` starts the new project empty. Pass `--copy` to copy existing records into the new project.
- While a clock runs in a local store, `split` stops with an error. Run `mental track stop` first.
- In a fork, `split` gives the fork its own project. `--copy` needs the records of the original project on this computer. Without them, it stops and creates nothing.

See [Repositories and clones](../identity.md).

## new

Alias of [`mental split`](#split). Creates a new project UUID for the current clone, optionally copying existing records.

<!-- cli:new -->
```text
mental new
```

| Flag | What it does |
| --- | --- |
| `--copy` | Take a copy of the records along, without the hours (default: start empty) |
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

Copy your projects, personal records, and conflict copies into a backup folder outside git worktrees and `~/.mental`.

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
- `backup` packs the home copy and the `./.mental` store of each clone together. When they hold different versions of a record, the newest one takes its place in the backup. Every other one goes to `other-versions/`, and the command names it.
- `backup` names a clone that it cannot read (`notRead` in JSON), and keeps the records of the last backup in the same folder. See [When a clone is not there](../backup.md#when-a-clone-is-not-there).
- `backup` refuses a folder that holds a pack from `handoff --share`.
- `backup` excludes Mental Track hours, configuration and model keys, and Mental Pro login tokens.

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
| `--replace` | Replace the packed projects in ~/.mental (requires `--confirm` REPLACE). A ./.mental store only gains missing records |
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
- In a `./.mental` store, `restore` only adds missing records and journal entries. It never overwrites or deletes a record there, also not with `--replace`, and it lists the ones that differ.
- `--replace` replaces records of the packed projects in `~/.mental` and the personal folder if present. It keeps conflict copies. Pass `--confirm REPLACE` unless you use `--dry-run`.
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

- `import` uses the project of the current clone when its git origin matches the pack, and otherwise the only project that matches. With several matches it stops with the code `ambiguous`. In a fresh clone, run [`mental status`](lookup.md#status) before `mental import` to create a binding.
- `import` refuses packs containing credential shapes unless you pass `--allow-secrets`.

See [Back up and move](../backup.md).

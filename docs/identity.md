# Repositories and clones

One repository can live in several folders on your computer: two clones, a git worktree, a fork, or a folder you moved. Mental uses a project ID in `~/.mental/bindings.json` to decide which folders share records.

## Check which project a folder uses

Run `mental where` inside any folder to see where its records live:

```bash
mental where
```

```text
root:    /home/ada/.mental/projects/944e0033-db79-4823-8f60-7f4f81557918
id:      944e0033-db79-4823-8f60-7f4f81557918
mode:    home
reason:  matched origin github.com/acme/shop at path
gitRoot: /home/ada/code/shop
```

`mental where` is read-only and never creates a project ID. Your first write in a new repository creates the ID.

```mermaid
flowchart TD
  accTitle: How Mental chooses the project for a git folder
  accDescr: Mental checks for a local .mental folder, then .mental-id, then the git origin, then the saved folder path, and finally checks for an upstream fork before creating a new project.
  A[Check ./.mental/] -->|has .mental-local| B[Use local store]
  A -->|no| C[Check .mental-id]
  C -->|known ID| D[Use that ID]
  C -->|missing or unknown| E[Match git origin]
  E -->|one match| D
  E -->|no match| F[Match saved path]
  F -->|match| D
  F -->|no match| G[Check fork or create]
```

If several projects share one `origin` and the path cannot identify one, Mental asks you to run `mental remap --to <id>`. Outside a git repository, Mental uses your personal folder at `~/.mental/`.

Run `mental remap` to list every project ID, name, origin, and path on this computer:

```bash
mental remap
```

```text
944e0033-db79-4823-8f60-7f4f81557918  shop
  origins  github.com/acme/shop
  paths    /home/ada/code/shop

Point this clone: mental remap --to <id>
```

## Clones, renames, worktrees, and monorepos

### Clone of a repository

Mental matches clones by their git `origin` address. SSH (`git@github.com:acme/shop.git`) and HTTPS (`https://github.com/acme/shop.git`) match the same project.

The host part (`github.com`) ignores letter case, and a trailing `.git` is stripped. The path part keeps letter case, so `github.com/ACME/shop` and `github.com/acme/shop` do not match.

### Rename or move a folder

Mental keeps the same project after a move if the `origin` matches one project or `.mental-id` names a known project.

A `./.mental/` store carries the ID of its project in `.mental/.mental-local`. After a move, a new folder name, or a new remote, Mental still knows the store, as long as the old folder is gone. A copy of the folder next to the original becomes a new project when the repository has no remote.

If the repository has none of these, Mental treats the moved folder as a new project. Reconnect it in two steps:

1. Run `mental remap` and copy the full project ID.
2. Run `mental link --to <id>` inside the moved folder.

`mental link --to <id>` and `mental remap --to <id>` do the same job. Both write `.mental-id` at the git root. Run `mental doctor --fix-ignore` so git ignores `.mental-id`.

### Git worktree

When the git `origin` matches one project, worktrees share it by default.

When the repository has no `origin`, each worktree starts a separate project. To share one project across worktrees, run `mental link --to <id>` inside the new worktree or copy `.mental-id` into it.

### Monorepo

Mental binds the git root, not a subfolder or package. Running commands inside `packages/checkout` uses the same project as running them at the repository root.

### Repository with no remote

Mental tracks a repository without a remote by its folder path. When you add a git `origin` later, Mental attaches that address to the same project and keeps your records.

Without a known `.mental-id`, an `origin` that matches another project takes precedence over the saved path. The old records stay in `~/.mental/projects/`. Run `mental remap` and `mental link --to <id>` if you want the old project back.

A `./.mental/` folder of a project that already has another git remote stays with its own project. `mental where` names the project that has the new remote and the `mental remap` command to join it.

## Split two clones or handle a fork

### Two clones that should not share records

If you keep two clones of `acme/shop` for separate work, split the second clone:

```bash
mental split
```

Pass `--copy` (`mental split --copy`) to copy the existing records into the new project instead of starting empty. The hours stay with the first project. `mental new` is an alias for `mental split`.

Mental writes `.mental-id` in the split clone so both clones stay separate. Because two projects now share the `github.com/acme/shop` origin, a third clone stops with an error until you pick one:

```text
Multiple bindings share origin github.com/acme/shop. Run mental remap --to <id>.
```

### Fork of a repository

Mental checks for a fork when a new clone has an unmatched `origin` and no matching ID or path. If `upstream` matches exactly one existing project, commands such as `mental where` stop:

```text
Origin github.com/ada/shop looks like a fork of shop (944e0033-db79-4823-8f60-7f4f81557918). Run mental remap --from 944e0033-db79-4823-8f60-7f4f81557918 or mental split.
```

Choose one of these commands:

| You want | Run |
| --- | --- |
| The fork shares the records of the original project | `mental remap --from <id>` with the ID in the message |
| The fork gets its own, empty project | `mental split` |
| The fork gets its own project with a copy of the records | `mental split --copy` |

`mental remap` also adds the fork's `origin` address to the original project's binding. Without `upstream`, a new clone with an unmatched origin starts a new project.

## Put records inside the repository

By default, records stay outside git in `~/.mental/projects/<id>/`. If you want one clone to keep its records inside `./.mental/` instead, add the ignore rule first and opt in:

```bash
mental doctor --fix-ignore
mental local --import
```

- `mental local` creates or reuses `./.mental/` and switches this clone to local mode without copying home records.
- `mental local --import` copies the home records into `./.mental/`, now or later. It never overwrites a record that is already there, and it merges journal days entry by entry.
- `mental local --move` does the same. Both commands leave the home copy in place by default.
- `mental local --move --delete-home` also deletes the home copy, but only when every record and every hour is in `./.mental/`.

Mental keeps the home copy when a record differs in the two places, or when another clone uses it. It tells you why:

```text
already present /home/ada/code/shop/.mental
kept /home/ada/.mental/projects/6d454525-790f-4163-8b5c-93fae4d2f7fc: these are different there, and nothing was overwritten: notes/vendor.md
```

Compare the two files, put the right text into both, and run the command again.

Keep these limits in mind when you use local mode:

- Other clones of the same repository stay on `~/.mental/projects/`.
- `mental backup`, `mental handoff --share`, `mental import` and `mental restore` use `./.mental/`. Restore only adds missing records there and never overwrites one, also not with `--replace`.
- `git clean -fdx` removes ignored folders, which deletes `./.mental/`.

To switch back, move `./.mental/` to a safe folder outside the repository. Records written in local mode do not copy back to `~/.mental/` on their own.

### Leftover .mental folder from an older setup

If a repository already has a `./.mental/` folder without a `.mental-local` marker file, Mental leaves it alone on read commands. On your first write, Mental imports recognized files into `~/.mental/projects/<id>/` and leaves the original folder in place.

### Override the folder for one command

Set `MENTAL_DIR` or pass `--dir <path>` to point a single command at an exact folder instead of resolving a git binding.

## Where to go next

- [Back up and move](backup.md): move records to a new computer or hand one project to a teammate.
- [Identity and backup commands](cli/identity.md): full flag list for `where`, `remap`, `link`, `split`, and `local`.
- [Troubleshooting](troubleshooting.md): fix binding errors and doctor checks.

# Back up and move

Back up your records into one folder, restore them on a new computer, or pack one project for a teammate.

## Back up your records

Run `mental backup --out <dir>` and pick a folder outside any git worktree and outside `~/.mental`:

```bash
mental backup --out ~/mental-backup
```

```text
backup 2 slice(s) (6 files) → /home/ada/mental-backup
```

Mental prints "slice" for each project. A backup packs all bound projects, personal records from `~/.mental/`, `conflicts/`, and each project's ID, name, and git origins. It includes the `./.mental/` folder of a clone in [local mode](identity.md#put-records-inside-the-repository). The file count excludes personal records and conflict copies.

Target folder rules:

- The target folder must be new, empty, or an earlier Mental backup folder.
- Running a second backup into the same folder replaces the previous backup and keeps no history. Mental makes the new backup completely before it replaces the previous one, so a backup that stops halfway leaves the previous one usable.
- Only one backup or restore uses a folder at a time. A second command waits two seconds, then stops with the error `busy`. Run it again when the first one is done. If none runs, delete the lock file that the message names.
- Mental refuses a folder that holds a pack from `mental handoff --share`.
- Backups are not encrypted. They store plain Markdown and JSON files, so protect the copy like your source code.

### When two places hold different versions

A project can have a home copy and a `./.mental/` folder in a clone. When both hold the same record with different text, the version with the newer `timestamp` takes its place in the backup. Every other version goes to `other-versions/` in the backup folder, and Mental names the record:

```text
backup 1 slice(s) (6 files) → /home/ada/mental-backup
different versions on this computer; the older ones are in other-versions/:
  6d454525  notes/vendor.md
```

`mental restore` does not read `other-versions/`. Open the file and copy what you still need.

### When a clone is not there

Mental remembers the folder of each clone. The folder of a clone in local mode can be missing, for example on a disk that is not connected. It can also hold a repository with another git remote now. Mental does not read such a folder. It prints the folder name, and keeps the records that the last backup in the same target folder had.

If the clone is still in use, run `mental status` in it, then back up again.

Mental stops the backup with the error `read` when it cannot open a record or a folder of a project. The last backup stays as it is.

### What backup leaves out

- Time tracking hours (`time.sqlite`). Export a report with `mental track export --out ~/hours.csv`. The report does not restore the clock history.
- Options, decision-model keys (`config.json`), and Mental Pro sign-in (`pro.json`).
- Local folder paths, generated `status/` files, `index.md`, search caches, and unbound folders in `~/.mental/projects/`.

## Restore from a backup

Preview the restore first with `--dry-run`, then run it without `--dry-run`:

```bash
mental restore --from ~/mental-backup --dry-run
```

```text
restore preview (nothing written) <- /home/ada/mental-backup
  a73e666a  adopted  4 new/newer
  bc831ca5  adopted  2 new/newer
```

`adopted` means that the project is new on this computer. The number is how many files would be written.

```bash
mental restore --from ~/mental-backup
```

### How restore merges when both sides changed

- Files that exist only on this computer stay untouched.
- Files that exist only in the backup copy in.
- When a decision, attention item, or note exists on both sides, the file with the newer `timestamp` wins and overwrites the older file without warning. On a tie, your local copy stays.
- When a journal day exists on both sides, Mental merges section by section. If two sections share the same minute and title with different text, Mental keeps both and marks the incoming heading `(from backup)`.
- Incoming journal sections append to the end of that day's file. If an older backup section lands last on today's journal, it becomes the current resume line. Run `mental park` or `mental handoff` afterward if you want to keep your newer resume.

### Restore into a repository-local folder

When a clone uses `./.mental/`, restore only adds records and journal entries that are missing there. It never overwrites or deletes a record in that folder, also not with `--replace`. It lists the records that differ:

```text
restore <- /home/ada/mental-backup
  6d454525  merged  1 new/newer, 5 kept (yours is newer)
    /home/ada/code/shop/.mental: only missing records are added; kept as they are there: notes/vendor.md
```

### When the new computer already has a project for the same origin

If you already wrote records in a clone of `acme/shop` before restoring, `mental restore` leaves the existing origin binding alone. It copies the backup files as a second project and reports `skipped-ambiguous`. Run `mental remap` to inspect both IDs, then run `mental link --to <id>` inside the clone to pick one.

### Replace packed projects completely

To wipe the packed projects in `~/.mental/` and replace them with the backup files, pass `--replace --confirm REPLACE`:

```bash
mental restore --from ~/mental-backup --replace --confirm REPLACE
```

This action cannot be undone. It replaces only the packed projects and, if included, your personal records. It never deletes `conflicts/`.

The backup holds the number of records of each project. When records are missing, for example because a copy stopped halfway, Mental refuses `--replace` and changes nothing. Without `--replace`, it adds the records that are there and names the incomplete parts.

## Move to a new computer

Follow these steps to carry Mental from your old computer to a new one:

1. Run `mental backup --out ~/mental-backup` on your old computer.
2. Copy `~/mental-backup` to your new computer with a drive or encrypted transfer.
3. Install Mental on the new computer and write no records yet.
4. Preview with `mental restore --from ~/mental-backup --dry-run`.
5. Run `mental restore --from ~/mental-backup`.
6. Clone your repositories. Mental links a clone automatically when its git `origin` matches exactly one restored project.
7. For a repository with no git `origin`, run `mental remap`, then run `mental link --to <id>` inside it.
8. To use `./.mental/` in a clone again, run `mental doctor --fix-ignore` and then `mental local --import` in it.
9. Export hours separately and re-enter options with `mental option`.

## Give one project to somebody

Pack one project at handoff time with `--share <dir>`. Choose a new folder outside the git worktree and `~/.mental`, or the folder of an earlier pack. Mental refuses a folder that holds a backup.

```bash
mental handoff \
  --title "Ready for refund webhook work" \
  --resume "Add the idempotency key to POST /charges, then run the checkout tests" \
  --share ~/shop-handoff
```

Mental writes `HANDOFF.md` (a plain summary readable without Mental), `backup.json`, and `slices/` inside `~/shop-handoff`.

Before you send the folder, check what `--share` packs:

- It packs **every** record in that project: open and resolved attention items, settled and superseded decisions, notes, journal, and records marked `--private`.
- It never packs your personal records, time tracking hours, or other projects.
- `--since YYYY-MM-DD` filters journal files by day. `--no-journal` leaves out the journal, and the latest resume and outcome in `HANDOFF.md` too.
- Mental blocks some credential patterns, not every secret. Review the whole folder before sending it. Use `--allow-secrets` only for a verified false positive. When Mental refuses the pack, it writes no journal entry and stops no clock.

On the receiver's computer, Ben clones `acme/shop`, runs `mental status` once so Mental creates a binding for the clone, and imports the pack:

```bash
mental import ~/shop-handoff
```

```text
imported 4 file(s) into 5b6cbdc0-094a-4a66-82d6-b96d883b947d
```

Import writes to the project of the clone where you run it, when the git origin matches. When several projects match and you are outside of them, import stops and asks you to run it inside the right clone. Importing the same pack again does not duplicate identical journal sections.

## Backup and share vs Mental Pro sync

| What you want | Backup or share | Mental Pro sync |
| --- | --- | --- |
| Move to a new computer once | `mental backup` and `mental restore` | Automatic after `mental login` and `mental sync` |
| Keep two computers in step | Copy and restore by hand each time | Background sync when you use Mental in linked projects |
| Hand a project to a teammate once | `mental handoff --share` and `mental import` | Ongoing updates with [team sync](pro/team.md) |
| Keep `--private` records to yourself | Included in `--share` packs | Held back by team sync |

See [How sync works](pro/sync.md) and [Mental Pro](pro.md) for details.

> [!WARNING]
> Do not put `~/.mental` in Dropbox, iCloud Drive, Google Drive, or Syncthing. Concurrent writes from two computers can corrupt `bindings.json`, break the search cache, and leave conflicted file copies that Mental cannot merge. Use `mental backup` and `mental restore` for point-in-time copies, or [How sync works](pro/sync.md) for continuous sync.

## Where to go next

- [Repositories and clones](identity.md): reconnect moved folders, split clones, and use `./.mental/`.
- [Identity and backup commands](cli/identity.md): full flag list for `backup`, `restore`, `import`, and `remap`.
- [How sync works](pro/sync.md): sync records across computers and teams automatically.

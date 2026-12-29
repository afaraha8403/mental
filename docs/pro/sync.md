# Sync across your computers

Write something on the laptop, and it is there when you sit down at the desktop. This page shows how a change travels, and what happens when two computers disagree. If you have not connected a computer yet, start with [Set up sync](start.md).

## How a change reaches your other computer

After `mental sync` or `mental project link` links a project, Mental can sync it in the background. Writes such as `mental journal` and reads such as `mental heartbeat`, `mental brief` and `mental status` can trigger sync. `mental search` and `mental why` do not. An idle computer does not check for new records on its own.

```mermaid
sequenceDiagram
  accTitle: How a handoff travels from laptop to desktop
  accDescr: Laptop writes a handoff and sends it to the server. When Mental runs on the desktop, it pulls the handoff into ~/.mental.
  participant L as Laptop
  participant S as Mental server
  participant D as Desktop
  L->>L: Writes handoff
  L->>S: Sends change
  Note over D: Idle desktop waits
  D->>S: Mental runs here
  S-->>D: Sends handoff
  D->>D: Updates ~/.mental
```

What `mental` and `mental search` show is what this computer has already received. To have the newest state now, run `mental sync`, then `mental`.

## See that it worked

Run `mental sync` in the repository to sync now:

```bash
mental sync
```

```text
synced shop (prj_HQpsdwdjCSTArwm9pcI6): pushed 5, pulled 0
linked: created
```

If the repository has an icon, a line `repository picture:` names the file that the web app now shows for it. See [the picture of a repository](app.md#the-picture-of-a-repository).

To see how the last sync went, also without a connection:

```bash
mental pro status
```

```text
Mental Pro: logged in to https://app.getmental.dev as profile default (device dev_7ewVy1GNmME9erOVbzz8).
Pro: active (as of 2026-12-26)
project: shop → prj_HQpsdwdjCSTArwm9pcI6
last sync: 2026-12-26T20:01:29.730Z (foreground) pushed 5, pulled 0
```

Look at the numbers after `pushed` and `pulled`, and the line `last sync`. See [Sync problems](troubleshooting.md) for warnings and errors.

## What syncs and what never does

Pairing a computer sends device details, not notes. Mental can upload records from linked repositories and your linked personal project. `--private` stops team sharing, not your own sync. We store synced records as readable text. Sync is not end-to-end encrypted. See [Privacy and security](privacy.md).

| Syncs | Not synced as files |
| --- | --- |
| Daily journal (`journal/YYYY-MM-DD.md`) | Other journal files, dotfiles, non-Markdown files |
| Decisions, attention, notes (`*.md`) | Conflict copies, `Sync conflict` items, top-level `index.md` and `log.md` |
| Current status (`status/current.md`) after `mental status` builds it | Time tracking, config, cache, search index |

## When both computers change the same record

Say Ada changes the same decision on the laptop and on the desktop before either has synced. Mental does not merge the two texts, and it does not lose one. The computer that syncs second prints:

```text
conflicts: 1 — your version is under conflicts/, see the "Sync conflict" attention item(s)
```

The version that arrived first stays in place. Yours is saved in the folder `conflicts/`, and an attention item reminds you to compare them. When one computer edits a record and the other deletes it, the edit wins.

```mermaid
flowchart TD
  accTitle: How sync resolves changes on two computers
  accDescr: Identical edits do not conflict. Different edits keep the server copy and save your local copy in conflicts/. Edits always beat deletes.
  A[Both computers changed file] --> B{What changed?}
  B -->|Same text| C[No conflict]
  B -->|Different text| D[Server copy stays at path]
  D --> E[Local copy saved in conflicts/]
  B -->|Edit vs delete| F[Edit wins]
```

To settle a conflict:

1. Compare the synced file with your copy in `conflicts/`.
2. Put the text you want in the synced file.
3. Delete the copy in `conflicts/`.
4. Resolve the `Sync conflict` attention item.
5. Run `mental sync`.

## Journal entries only add up

Entries that you write on the same day on two computers never conflict. Mental puts them in one file, in the order of their time. Editing or deleting an entry does not erase the original from your other computers or your server export. Delete unwanted local copies by hand. A fresh download can bring them back.

| You … | Your other computers | A new computer | Your team |
| --- | --- | --- | --- |
| Add an entry | Get it | Gets it | Gets it if [eligible for sharing](team.md#what-stays-private) |
| Edit an entry the team never got | Keep the old, add the new | Gets both | Not shared |
| Edit an entry the team has | Keep the old, add the new | Gets the new one | Gets the new one |
| Delete an entry | Keep it | Gets it again | Keeps it |

## Deletes, and why Mental sometimes waits

Delete the file of a decision, attention item or note, and the next sync removes it on the server. Your other computers move their copy to `conflicts/deleted/`, so you can still get it back. When many records disappear at once, Mental suspects an accident. It syncs everything else and waits with the deletes:

```text
9 delete(s) held back, not sent. Run `mental sync --confirm-deletes` if you meant to delete them.
```

Your other computer waits in the same way before it deletes many files. You have two ways out:

- **You meant it.** Run `mental sync --confirm-deletes` on the computer where you deleted the files, then on each other computer.
- **It was a mistake.** Run `mental project unlink`, then `mental sync`. The files come back from the server. You can also put them back from a [backup](../backup.md).

Mental waits when one sync would delete:

- more than 20 records,
- 5 or more records that are over a quarter of the project, or
- 3 or more records that are the whole project.

Journal entries do not count here.

## Records held back as a possible secret

Before Mental sends a record, it looks for passwords, keys and personal paths in the text and the file name. A matching record stays on this computer. The scan does not change your file or catch every secret.

```text
held back 2026-12-26 15:01 (home-path) — never sent
held back notes/vendor.md (secret-prose) — never sent
```

A journal entry is named by date and time only, because its title could hold the secret. Remove or rephrase the text, then run `mental sync` again. Holding back an edit does not withdraw earlier copies from the server or team.

| Kind | What Mental looks for |
| --- | --- |
| Keys and tokens | Private keys, API keys, bearer tokens, JWTs, random tokens |
| `.env` values | Local `.env` values of at least 8 characters, not `.env.example` or templates |
| Passwords and links | URL passwords, password prose, key-like secrets, Mental invite links |
| Personal paths | Home paths like `/Users/...`, `/home/...`, `C:\Users\...` |
| File issues | Oversized files, control characters, invalid UTF-8 |

## Less common cases

### Away for a month

The server normally remembers deletes for 30 days. If it has forgotten deletes since your last sync, Mental reads the whole project again. Unchanged files deleted elsewhere move to `conflicts/deleted/`, subject to the same mass-delete checks. Files that you edited on this computer stay, and Mental sends them.

### Restored from a backup

A [backup](../backup.md) can hold a file that you deleted after you made it. If the server still has the deletion marker, Mental asks before it sends the file again. Run `mental sync --keep-restored` to keep these files, or `mental sync --accept-deletes` to move them to `conflicts/deleted/`.

To keep only some of them, delete the others first, then use `--keep-restored`.

### The project folder is gone

If the whole folder below `~/.mental/projects/` is deleted, moved or replaced, the next sync downloads everything again. Mental never takes a missing folder for deleted records.

### The repository has a new address

Computers that already sync keep syncing. A new computer that clones the new address does not find the old project and would start an empty one. Give it the project once: `mental sync --project prj_…`. You find the ID with `mental pro status` on a computer that already syncs.

### Notes outside a repository

What you save outside any git repository syncs too, after you ask for it once. On the first computer, run `mental project link --create`, then `mental sync`. On the second one, `mental sync` outside a repository is enough.

## Where to go next

- [Plans and limits](plans.md): sync quotas and project limits.
- [Computers and profiles](devices.md): manage signed-in devices and profiles.

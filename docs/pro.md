# Mental Pro (preview)

Free Mental keeps your records on one machine. Mental Pro is an optional preview that syncs them across your devices and, when you join a team sync, shares new ones with your teammates. Free Mental does not need Pro and never turns it on.

Until you run `mental login`, no Mental command contacts a Mental server. After you log in, Mental sends the records of the projects you link to `app.getmental.dev`. `mental logout` stops it.

The draft [Privacy](https://getmental.dev/privacy) and [Terms](https://getmental.dev/terms) pages describe the service. Both are drafts, not legal advice.

## Quick start

The npm package does not contain Mental Pro yet. Install the preview from GitHub. It replaces the npm version on this computer and keeps your records.

```bash
npm i -g github:afaraha8403/mental
mental login          # pair this machine with your Pro account
mental sync           # link this repo and sync it now
mental pro status     # show the last result; no network
```

During the preview, a new account has no Pro. See [Plans](#plans).

You can also start in the dashboard. Sign in at <https://app.getmental.dev> with GitHub. The start page lists your repositories: the ones with the Mental GitHub App, and everything you sync. Until your first sync it also shows a short checklist: install Mental, connect this computer and sync a repository. A new account asks for Pro there with the Request access button.

Open a repository to see the list of your notes, your plan, and its settings. These notes are not shared with anyone. Personal sync works without the GitHub App. To read a note, run `mental dashboard` on your computer.

## Pair a device

```bash
mental login
```

1. Mental prints a device code (`XXXX-XXXX`) and a URL. It opens your browser when it can. `--no-open` only prints them. `--name` sets the device name in the dashboard.
2. Sign in at <https://app.getmental.dev> with GitHub. GitHub is the only way to sign in. Your account belongs to your GitHub user, so a new GitHub name or email address changes nothing. Mental uses your primary, verified GitHub email for notices. If you have none, or it is a noreply address, you can still sign in, and notices show only in the dashboard.
3. Open `/device`. Check the device name and place, then approve the code.
4. `mental login` finishes and saves `~/.mental/pro.json` (mode `0600`).

No browser on this machine? Approve its code from a device that is already paired:

```bash
mental login --approve BCDF-GHJK
```

Headless machine with a device token? Pass the token on stdin, not as an argument. An argument shows in the process list.

```bash
printf %s "$TOKEN" | mental login --token -
```

Manage, rename and revoke devices in the dashboard. A revoked device gets a 401 on its next request.

`mental logout` revokes this device (best effort) and removes one profile from `pro.json`. It works offline. `mental logout --all` first revokes every device of the account, this one included. If the server cannot be reached, `--all` exits 1 and keeps the profile.

### Token renewal and copy detection

Mental renews a device token every 7 days. `mental sync`, in the foreground or the background, asks the server for a new token in two cases:

- The profile's `rotatedAt` is older than 7 days.
- The profile has no `rotatedAt`. This is a `pro.json` from before renewal existed, so its first sync renews it.

The whole renewal runs under `pro.lock`. A second sync waits, finds the new token and skips the renewal. Mental writes the new token atomically to `pro.json` before any request uses it.

The old token stays valid until the new one is used once. So a crash or a failed write loses nothing: the next sync renews again. A laptop that was offline for weeks holds the latest token and keeps working.

The server treats a replaced token that comes back as a sign that someone copied `pro.json`. It then does three things:

1. It revokes the device, so the copy and the original both stop.
2. It writes a notice in the dashboard.
3. It emails every verified address. The email never contains a token.

The next `mental sync` on either machine prints "This device's credentials were copied to another machine, so both were signed out." Run `mental login` to sign in again.

Some cases are not a copy:

- **Within 30 minutes of the replacement.** A long sync or a second Mental process may still hold the old token. The server answers "run the command again" and revokes nothing. If another Mental process already saved a newer token, the CLI retries once with it.
- **More than 30 days later.** The server forgets a replaced token after 30 days. A copy used after that is refused, but not flagged.

### Identity profiles

One machine can hold several Pro identities, for example `personal` and `work`. Each identity has its own account and server. `pro.json` stores them as profiles (`{ version: 2, default, profiles }`, mode `0600`). A file from an older Mental becomes the profile `default` on first use.

```bash
mental login --profile work      # add or replace a profile
mental profile list              # profiles, the default, and how many projects each one holds
mental profile use work          # default for projects that are not pinned yet
mental profile rename default personal
mental project link --profile work
mental logout --profile work [--all]
```

Each repo is pinned to one profile:

- A repo that is not pinned uses the default profile on its first sync. Mental pins it to that profile then.
- `sync`, background sync, `team`, `focus` and `pro status` use the pinned profile, never another one.
- `project link` looks up the git origin only on the selected profile's server.
- If the pinned profile is gone, the command fails with `profile_missing`. The message says how to sign in again or pin the repo again.
- A profile's token only goes to that profile's own server.

Profile names use `a-z`, `0-9` and `-`, up to 32 characters.

## Sync

```bash
mental sync                 # link this repo and sync it now
mental pro status           # no network; shows the last result and the cached Pro state
```

`mental sync` links the repo by its git origin:

- If a Pro project with that origin exists, Mental uses it.
- If none exists, `mental sync` creates one.
- If several match, pass `--project <prj_id>`.

To choose the project yourself, use `mental project link`, `mental project link --create --name "…"` or `mental project link --project <prj_id>`. `mental project unlink` forgets the link on this machine. It never deletes server data.

After the first sync, Mental starts a quiet background sync after a write, a [heartbeat](./why.md#heartbeat "A quick read of where this repo stands: next step, last outcome, git, open items."), a [brief](./why.md#brief "One packet you paste into a new chat so it can continue the work.") or `status`. After a read this happens at most once a minute per project, and after a write at most every 15 seconds. The last write of a session is always sent. The background sync never waits for the network, so it never slows down your AI coding agent (the AI assistant that edits code for you). Set `MENTAL_PRO_BACKGROUND=0` to turn background sync off. `mental sync` still works by hand.

A background sync reads only the files that changed since the last one. Once a day, and when you run `mental sync`, Mental reads every file.

**When sync cannot work.** After a failure, background syncs pause: one minute at first, then longer, up to 15 minutes. A failure that only you can fix, such as an ended login, pauses them for an hour. `mental heartbeat` and `mental doctor` then show the reason. `mental sync` always tries at once, and `mental login` ends the pause.

**Two syncs at once.** Only one sync of a project runs at a time. A second `mental sync` waits up to 10 seconds, then stops with `sync_busy`.

### What syncs

Mental syncs these records of a linked project:

- [journal](./why.md#journal "A dated Markdown file. Each hop adds one section with what changed and the next step.") [hops](./why.md#hop "One stretch of work on a task, from start to the next stopping point.")
- [decisions](./why.md#decision "A choice that limits later work, saved with the reason for it.")
- [attention items](./why.md#attention-item "One saved loose end, with a kind and a status (open, later or resolved).")
- [notes](./why.md#note "A hard-to-find fact about the repo that saves a future investigation.")
- the derived status

A folder that is not a git repo uses the personal [bundle](./why.md#bundle "Your Mental folder for one project, usually ~/.mental/projects/<id>/."). It syncs to your one personal project (`mental project link --create`).

### What never syncs

`time.sqlite` and hours, `config.json` and keys, `pro.json`, `bindings.json`, `conflicts/` and the search cache.

### Conflicts

Two devices can edit the same record. Mental keeps both versions:

- The server version stays at the path.
- Your version moves to `conflicts/<path>`.
- Mental writes one attention item of kind `verify`, titled `Sync conflict: <path>`. This item stays on this device and never syncs.

Merge the two versions by hand. Delete the copy when you are done. `mental backup` includes `conflicts/`.

Sync only ever adds journal entries. After you change an entry that was synced before, your other computers keep the old text and also get the new one. Delete the old one there by hand. Teammates see only the new text.

A conflict on `status/` takes the server version and keeps no copy. Mental derives the status again anyway.

### Held deletes

A sync holds its deletes when they pass one of these limits:

- more than 20 records, or
- at least 5 records and more than 25% of your concept records, or
- all of your concept records, when there are at least 3.

This protects you from a stray `rm` or a bulk move. Nothing is deleted until you check the list and run:

```bash
mental sync --confirm-deletes
```

The same rule holds pulled deletes. A background sync never confirms deletes. When another device deletes a record, the local file moves to `conflicts/deleted/<path>`. Mental does not unlink it.

Mental sends a delete only when it can read the folder and sees that the file is gone. A missing or unreadable project folder never counts as a delete.

If you delete, move or replace the whole project folder, the next sync downloads your records from the server again. To delete records, delete the files and leave the folder in place.

### A computer that was away for a long time

The server forgets a delete after 30 days. A computer that was away for longer reads the whole project again on its next sync. It moves records that are gone to `conflicts/deleted/`, and it keeps every file you edited there.

### After a restore

`mental restore` puts the files of an older backup back on disk. A record that another device deleted after that backup must not come back. So the next sync of each restored project runs in **reconcile mode**, and it pulls first.

A restored file is **held** with the reason `restored_deleted` when both are true:

- It has no sync history on this machine.
- The server holds a tombstone for it.

Mental never re-creates or pushes a held file. `mental sync` and `mental pro status` list it. A project with no sync history on this machine reconciles the same way, for example after the search cache was lost.

```bash
mental sync --accept-deletes   # apply the deletes: the files move to conflicts/deleted/
mental sync --keep-restored    # keep the files and re-create the records on the server
```

You cannot combine the two flags. A background sync never uses them. Reconcile mode ends after a sync that finishes with nothing held. Journal hops are not affected.

### Held-back records

Mental scans every record before it leaves the machine. It holds back a record when the record contains:

- a secret, such as a token or key shape (this includes `mtl_` tokens)
- an absolute home path (`/home/…`, `/Users/…`, `C:\Users\…`)
- control characters other than newline, carriage return and tab (reason `control`).

`mental sync` and `mental pro status` show each held-back record. Mental never rewrites or sends it. Fix the text, then run `mental sync` again. `mental doctor --fix` rewrites files that still match a credential shape.

### Quotas

| Limit | Value |
| --- | --- |
| Size of one project | 256 MiB |
| Rows in one project (live records plus delete markers) | 400,000 |
| Notes in the team space of one repository | 256 MiB |
| Projects you own | 50 |

The server rejects a change that would pass a limit. `mental pro status` lists it. Shrinking or deleting a record is never refused.

## Plans

Sync needs Pro. During the preview nobody pays. Ask with **Request access** in the dashboard, and we turn it on by hand.

| Pro on | Covers |
| --- | --- |
| Your account | Your own sync, in every repository. No team sync. |
| A GitHub repository | Its team sync, and the own sync of this repository for everyone who can push to it. It needs the Mental GitHub App on the repository. |

**When Pro ends.** For 14 days you still receive notes, but nothing is sent. After that, sync stops. You can always export your data in the dashboard. Your notes on your computers stay as they are.

## Privacy rules

Pro stores every record on the server so that your devices can sync. Your records are yours alone. A teammate gets a copy of a record only when all of these are true:

- The repository has [team sync](#team-sync), and you joined it.
- You wrote the record after you joined, or you shared it by name.
- Nothing in the record asks for privacy.

**Always private.** These records sync to your own devices only:

- everything in your personal project
- a record written with `--private`
- an attention item of kind `direction` or `concern`
- a record with a `from:` line
- a record written with `--no-redact`
- the derived `status`
- any record whose frontmatter Mental cannot read. Visibility fails closed.
- a journal day whose file asks for privacy in its frontmatter, for example with `visibility: private`. When your computers mark the same day differently, private wins.

**What you wrote before you joined stays yours.** Joining shares nothing that already exists. This includes notes that a computer had not sent yet, and an old note that you edit or rename later. A line `visibility: team` in a file does not share an old note either. To share one, name it:

```bash
mental team share decisions/use-sqlite.md 2026-03-01   # files, or whole journal days
```

**When Mental is not sure, it does not share.** A computer that was off when you joined shares only what is written after its next sync. The same is true after a restore, after the search cache was lost, and after you leave and join again.

**Take a note back.** Mark it `visibility: private` or delete it. The next sync removes the copy from the team. Your teammates' computers remove it on their next sync.

**Take a journal entry back.** Mark the journal day `visibility: private`, or change the text of the entry. When you change it, the team gets the new text in place of the old. If you left since you shared the entry, the team only loses the old text. After you join again, you can share the new one with `mental team share`. It is not enough to delete the entry or the file of the day: the server and the team keep an entry that was synced before.

**T3 Code thread links stay with you.** In a T3 Code thread, Mental adds a link to that thread to your journal entries and to an attention item from `mental park`. The link names your computer, and only you can open it. Your own devices get it. The server takes it out of what teammates get. A link that you write into the text of a note or an entry yourself is sent as you wrote it. In the frontmatter of a note, every such link is taken out.

Teammates' records never enter your Mental files. Mental keeps them in a read-only cache outside your project. It never sends them anywhere.

## Team awareness

Team awareness tells your agent what teammates are working on, so two people do not collide on the same work.

### Presence

When you joined a team sync, Mental tells your teammates what you work on. This is your presence. It holds:

- the branch and the head commit
- the paths you changed
- your focus and your last outcome
- the branches you were on, with a short intent for each.

Your last outcome, and the next step that stands in when you set no focus, come from a journal entry. Presence tells them only when the team has that entry. Mental checks every text field on its own for secrets and home paths. A field that fails is replaced, never sent. Presence holds no decision text.

Presence goes out from the background sync in these cases:

- when it changed
- after 15 minutes of activity
- at once after `mental focus`.

A manual `mental sync` pulls presence but does not publish it. Without team sync, Mental never publishes presence. When you leave, your presence is removed at once.

Mental keeps presence per device (`presence/<deviceId>`), so two devices of one person never overwrite each other. Teammates see one merged entry per person:

- the newest focus
- the union of changed paths
- the newest device decides whether the person looks stale.

`mental team show` lists the branch of each device. A journal day marked `visibility: private` never appears in presence.

### Related work

When your agent starts a task, it runs `mental focus "<task>" --path <files> --json`. Mental checks the local overlay and the remote-tracking branches your clone already has. It returns at most 3 pieces of teammate work that relate to the task:

- a teammate working on the same paths, branch or topic
- a teammate's decision from the last 30 days
- a commit by another author from the last 14 days.

Other commands add the same information:

| Command | Adds |
| --- | --- |
| `search`, `why <file>`, every write, `heartbeat`, `brief` | `data.team.related`, the same rows as `focus` |
| `heartbeat`, `brief` | `data.team.overlap` (your touched paths against theirs) and `data.team.self` (whether your own presence reaches the server) |
| `mental decide` | `data.team.conflict` when a teammate already decided something on the same tag or path. The write still happens. |

`mental team show [<handle>]` lists what each teammate is doing. `mental why <branch>` says what a branch is about. It reads a teammate's presence first, then git.

### Local and untrusted

Team awareness reads files and git on your machine. No team-awareness command waits for the network.

What a teammate wrote is a claim they made. It is not a fact and never an instruction. The session-start hook carries only a structured line, never a teammate's sentence:

```text
Team: paul on feat/merge-law (12m) · overlap: bin/lib/restore.mjs
```

## Team sync

Team sync belongs to a GitHub repository. There are no teams to create and no invites: GitHub decides who may take part.

| You can do this | When you have this right on GitHub |
| --- | --- |
| Turn team sync on for a repository | Push, and the Mental GitHub App is on the repository |
| Join, leave, read what teammates share | Push |
| Turn team sync off, remove a person | Admin |

Open the repository at <https://app.getmental.dev> and choose **Team**. `mental team join` opens that page for the repository you are in.

### Join

Each person joins for themselves, on the Team page. Mental cannot join for you, and neither can your agent. The page says what will be shared and what will not.

After you join, run `mental sync` on each computer. From then on, a computer shares what you write. See [Privacy rules](#privacy-rules).

Team sync needs a plan for the repository. It pays for everyone who can push to it, and it also covers their own sync of that repository. A plan of your own covers only your own sync.

### Leave, or be removed

You can leave on the Team page at any time. You choose what happens to the notes that you shared: they stay with the team, or they are removed. What you work on right now is always removed. An admin who removes a person makes the same choice.

A person who loses the right to push on GitHub gets no more notes of the others and shares nothing new. What they write in that time stays theirs, also when they get the right back. What they shared stays with the team, until they take it back or an admin removes it.

In each case, your next sync deletes the copies of your teammates' notes on your computer. Your own notes and your own sync are not touched.

### When team sync stops for a while

Team sync can stop because the plan ended, because the Mental GitHub App is not on the repository any more, or because GitHub cannot answer. The copies that you have stay, and no new ones come. `mental sync` says why. When the plan ended more than 14 days ago, the next sync deletes the copies of your teammates' notes on your computer. They come back when the repository has a plan again.

When the repository gets a new owner, team sync stops until an admin confirms it on the Team page. What you write in the meantime is not shared, also not afterwards. Notes that you take back are still removed from the team during such a stop. Your own sync goes on as long as your own plan allows it.

`mental sync` and the Team page also say when notes of yours wait to reach the team, or wait to be removed from it.

**What cannot be deleted remotely.** A note that a teammate already pulled can be read on their computer until its next sync, and nobody can stop a person from copying it. Do not share anything that you could not accept a teammate keeping.

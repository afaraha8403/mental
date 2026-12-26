# Mental Pro (preview)

Free Mental keeps your records on one machine. Mental Pro is an optional preview that syncs them across your devices and shares them with teammates. Free Mental does not need Pro and never turns it on.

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

During the preview, a new account has no Pro. Sync works only when the owner of the project holds Pro. See [Pro grants (preview)](#pro-grants-preview).

You can also start in the dashboard. Sign in at <https://app.getmental.dev> with GitHub. The start page lists your repositories: the ones with the Mental GitHub App, and everything you sync. Until your first sync it also shows a short checklist: install Mental, connect this computer and sync a repository. A new account asks for Pro there with the Request access button.

Open a repository to see the list of your notes, your plan, and its settings. These notes are not shared with anyone. Personal sync works without the GitHub App. To read a note, run `mental dashboard` on your computer.

## Pair a device

```bash
mental login
```

1. Mental prints a device code (`XXXX-XXXX`) and a URL. It opens your browser when it can. `--no-open` only prints them. `--name` sets the device name in the dashboard.
2. Sign in at <https://app.getmental.dev> with GitHub. GitHub is the only way to sign in. Your account belongs to your GitHub user, so a new GitHub name or email address changes nothing. Mental uses your primary, verified GitHub email for notices and invites. If you have none, or it is a noreply address, you can still sign in, and notices show only in the dashboard.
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
- `sync`, background sync, `join`, `focus` and `pro status` use the pinned profile, never another one.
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

- a secret, such as a token or key shape (this includes `mtl_` tokens and join links)
- an absolute home path (`/home/…`, `/Users/…`, `C:\Users\…`)
- control characters other than newline, carriage return and tab (reason `control`).

`mental sync` and `mental pro status` show each held-back record. Mental never rewrites or sends it. Fix the text, then run `mental sync` again. `mental doctor --fix` rewrites files that still match a credential shape.

### Quotas

| Limit | Value |
| --- | --- |
| Size of one project | 256 MiB |
| Rows in one project (live records plus delete markers) | 400,000 |
| Projects you own | 50 |
| Teams you own | 10 |

The server rejects a change that would pass a limit. `mental pro status` lists it. Shrinking or deleting a record is never refused.

## Privacy rules

Pro stores every record on the server so that your devices can sync. In a team project, the visibility of a record decides whether your teammates can see it.

**Always private.** These records sync to your own devices only:

- everything in a personal project
- a record written with `--private`
- an attention item of kind `direction` or `concern`
- a record with a `from:` line
- a record written with `--no-redact`
- the derived `status`
- any record whose frontmatter Mental cannot read. Visibility fails closed.
- a journal day whose file asks for privacy in its frontmatter, for example with `visibility: private`. When your computers mark the same day differently, private wins.

**Team-visible.** In a team project, every other record written after you linked the project to the team is team-visible. Your history from before you joined stays private. An older record stays private when you edit it, and `mental sync` says how many did. It goes to the team only when its frontmatter says `visibility: team`.

**T3 Code thread links stay with you.** In a T3 Code thread, Mental adds a link to that thread to your journal entries and to an attention item from `mental park`. The link names your computer, and only you can open it. Your own devices get it. The server takes it out of what teammates get. A link that you write into the text of a note or an entry yourself is sent as you wrote it. In the frontmatter of a note, every such link is taken out.

Teammates' records never enter your Mental files. Mental keeps them in a read-only cache outside your project.

## Team awareness

Team awareness tells your agent what teammates are working on, so two people do not collide on the same work.

### Presence

In a team project, each member's Mental publishes a `presence` record. It holds:

- the branch and the head commit
- the paths you changed
- your focus and your last outcome
- the branches you were on, with a short intent for each.

Presence is current state, so the rule for history does not apply to it. Mental checks every text field on its own for secrets, home paths and invite links. A field that fails is replaced, never sent. Presence holds no decision text. Teammates see your team-visible decisions through the normal overlay.

Presence goes out from the background sync in these cases:

- when it changed
- after 15 minutes of activity
- at once after `mental focus`.

A manual `mental sync` pulls presence but does not publish it. Personal and account projects never publish presence.

Mental keeps presence per device (`presence/<deviceId>`), so two devices of one person never overwrite each other. Teammates see one merged entry per person:

- the newest focus
- the union of changed paths
- the newest device decides whether the person looks stale.

`mental team show` lists the branch of each device. If the server still has the older one-per-account `presence` record, the next publish removes it. A journal day marked `visibility: private` never appears in presence.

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

## Teams

A team has an owner, admins and members. Create a team in the dashboard at <https://app.getmental.dev>.

| Role | Can do |
| --- | --- |
| Owner | Everything. Grants and changes owners. A team keeps at least one owner |
| Admin | Manages admins, members, invites and team projects |
| Member | Sees the team and the projects they are admitted to |

There are two levels of membership. Team members can see the team. Project members get the notes of that project. When you join a team, you do not join any project.

Each team project has maintainers and members. Owners and admins admit people to a project. A maintainer admits members to their own project. The join policy of a project is `admin` (people are added) or `request` (members ask, and a maintainer approves).

Open a team in **Teams** and then one of its projects for the project page: **Overview** (repositories, how to connect a computer), **Members** (who is in the project, add from the team, invite by email, change roles, remove) and **Settings** (rename, join policy, move to a team, delete). The **Teams** page has **Members** (the people on the team and pending invites in one list), **Projects** and **Settings** (the audit log, and leaving the team).

### Move a personal project to a team

A repository you sync alone is a personal project. If you later work with a team on it, open the project, then Settings → Move to a team. You must own the project and be an owner or admin of a team that has Pro. The project keeps its id, repository and everything already synced, so your computers keep syncing with no action on your side. You become its first and only member (maintainer); other team members are added when you admit them or invite them. The move is refused when the team already has a project for the same repository (nothing is merged), and the project of notes that belong to no repository cannot move. The team's audit log records the move.

What was synced before the move stays private to you, as history does when you join a team project (see Visibility). A computer notices the change within 5 minutes, because it re-reads a project's owner at that interval.

### Invites

An owner or admin invites a person by email, and picks a role and the projects. Use Invite on the Members tab of the team. Or use Invite by email on the Members tab of a project, which also admits the person to that project. The invite has these limits:

- It works once.
- It expires in 7 days.
- It works only for the invited address: the person signs in with the GitHub user that has it as primary email. A forwarded email does not work.

The dashboard also shows the link with a copy button, in case the email does not arrive.

The person opens the link, signs in as the invited address and accepts. The page then shows a join ticket (`mtl_join_…`, valid 30 minutes) and three ways to connect:

1. **I have Mental.** In the project's repository, run `mental join mtl_join_…`.
2. **I don't have Mental.** Check `node -v` (22.13 or newer). Run `npx -y github:afaraha8403/mental join mtl_join_…`. Or install with `npm i -g github:afaraha8403/mental`, then run `mental join mtl_join_…`. The first command sets up the skill and rule.
3. **Let my agent do it.** Copy the prompt from the page.

`mental join` does three things:

1. It pairs this machine, if needed.
2. It binds the repo when its git origin matches the project.
3. It runs the first sync.

If the repo does not match, `mental join` prints the clone URL and exits 3. Use `--yes` to bind without a question. Use `--binding <uuid>` when several local projects match. Pass `-` to read the ticket from stdin.

### Removal

When an owner or admin removes you, your next sync gets a refusal with a purge flag. Mental then deletes the cached copy of that project's teammate records and unlinks the project. Your own records stay on your machine and do not upload again. To keep them in Pro, run `mental project link --create` for a personal project, or `mental join` with a new invite.

**What cannot be deleted remotely.** A record that a teammate already pulled stays on their machine. Mental cannot reach into another person's computer. Do not put anything in a team project that you could not accept a teammate keeping.

## Settings

| Variable | Effect |
| --- | --- |
| `MENTAL_PRO_SERVER` | Server for a fresh `mental login`. Use it only for a server you trust: a fresh login sends the token request there. Stored tokens go only to the server saved in `pro.json`. A different value later is ignored, with a warning |
| `MENTAL_PRO_BACKGROUND=0` | No background sync. `mental sync` still runs by hand |

## Pro grants (preview)

A new account has no Pro. While Mental Pro is a preview, the maintainer grants Pro by hand. Billing replaces this later.

**Who holds Pro.**

- An account holds Pro when it has an active `pro` grant.
- A team holds Pro when it has its own active grant, or when an active owner of the team holds account Pro.
- The grant of an admin or a member never counts for the team.
- A repository on GitHub holds Pro when it has its own active grant. That grant covers the private sync of this repository for everyone who can push to it. The server asks GitHub for the push right, and uses the answer for 10 minutes. While GitHub does not answer, the last answer counts for up to an hour. For each person, the grant covers one project of the repository: the oldest one.
- If the owner is demoted or removed, the team loses that Pro.

**What needs Pro.**

- Sync of a project (push and pull) needs the Pro of the project owner: the account for an account project, the team for a team project. For an account project of a GitHub repository, a grant of that repository is enough.
- To create a team, your account must hold Pro.
- To send or resend an invite, the team must hold Pro.
- Without Pro, the server answers 402 `pro_required`.

**Renewal rule.** A grant is open-ended, or it ends on a date you set (the end of that day, UTC). The maintainer renews it by hand. Running `grant` again for the same account or team moves the end date of the active grant. Nothing renews by itself.

**Grace.** For 14 days after a grant ends, you can still read and export the project, but not write to it. `push` answers 402 `pro_lapsed` with `error.grace_until`. After the 14 days, sync answers 402 `pro_required`. Export always works. Mental never touches your local files.

**In the CLI.**

- During grace, `mental sync` still pulls and reports the pushes as paused: `pushes paused: Pro ended; syncing is read-only until <date>; pulls still work`.
- The exit code is 0. `data.paused` is `{ reason: "pro_lapsed", graceUntil, count }`, with `graceUntil` in epoch milliseconds.
- After grace, or when no owner holds Pro, `mental sync` exits 1 with `pro_required`: "Pro is not active for this project's owner."
- `mental pro status` shows the account's Pro state as of the last foreground sync. It makes no network call.

**Where you see it.** `GET /v1/me` (the CLI) and `GET /v1/dash/me` return `pro: { active, source, ends_at, grace_until }`. `GET /v1/dash/me` also returns `team_pro: [{ id, name }]`, the teams you are in that have active Pro. `source` is `account`, `team` or `owner`. `grace_until` is set only while grace runs. `GET /v1/dash/teams/:id` returns the same object for the team.

If you have no Pro of your own but your team has it, the dashboard shows "Pro through Acme" and no Request access button. Your team projects sync. Your own projects still need Pro on your account.

The maintainer runs the operator script from `service/`. Use `--remote` for production, or `--local --persist-to <dir>` for a local database.

```bash
node scripts/pro.mjs requests --remote                          # who asked for access
node scripts/pro.mjs grant  --account acc_... --remote           # the account id from the request
node scripts/pro.mjs grant  --github ada --remote               # the account of this GitHub user
node scripts/pro.mjs grant  --email ada@example.com --until 2027-03-31 --note "pilot, renew in March" --remote
node scripts/pro.mjs grant  --team acme-robotics --remote       # open-ended
node scripts/pro.mjs grant  --repo acme/app --remote            # everyone who can push to this repository
node scripts/pro.mjs revoke --email ada@example.com --remote    # ends the grant now; grace starts
node scripts/pro.mjs revoke --repo repo_... --remote            # by the id from `list`, when two repositories had the same name
node scripts/pro.mjs list --remote                              # every grant, with its status
node scripts/pro.mjs link --account acc_... --github ada --remote
```

`link` connects an account from before GitHub sign-in to a GitHub user. That person can then sign in to the account. It never replaces an existing connection.

## Your data

- **Export.** In the dashboard, open Settings → Data and click "Export my data". You get a JSON file of every project you own, plus your own records in the team projects you belong to. Export does not need an active Pro entitlement.
- **Delete a project.** In the dashboard, open the repository, choose Settings, then Delete synced notes, and type the project name to confirm. For a team project, use the Settings tab of its project page. Mental wipes the server data. Your local files stay.
- **Delete your account.** In the dashboard, open Settings → Data. This deletes your devices, sessions and projects on the server. If you are the only owner of a team that others still use, transfer ownership first.
- **Local files.** Mental Pro never deletes your local [OKF](./why.md#okf "The file format Mental writes: plain Markdown files with a short YAML header.") files. `mental logout` and `mental project unlink` leave them in place.

## Check what is on

```bash
mental doctor --json        # the "pro" row of "network": active only after login
mental pro status           # no network
```

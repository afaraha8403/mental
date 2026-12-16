# Mental Pro (preview)

Mental Pro is an optional preview. It syncs your Mental records across your devices and shares them with teammates. Free Mental does not need it. Free Mental never turns it on.

Until you run `mental login`, no Mental command contacts a Mental server. After you log in, Mental sends records of the projects you link to `app.getmental.dev`. `mental logout` stops it.

The draft [Privacy](https://getmental.dev/privacy) and [Terms](https://getmental.dev/terms) pages describe the service. Both are drafts, not legal advice.

## Get started with Mental Pro

Sign in at <https://app.getmental.dev> with your email. The dashboard opens on a short checklist: install Mental, connect this computer with `mental login`, sync a repository with `mental sync`, and invite your team. Pro is a preview, so a new account asks for access there with the Request access button.

## Pair a device

```bash
mental login
```

1. Mental prints a device code (`XXXX-XXXX`) and a URL, and opens your browser when it can. `--no-open` only prints them. `--name` sets the name shown in the dashboard.
2. Sign in at <https://app.getmental.dev> with your email. Mental sends a one-time link.
3. Open `/device`, check the device name and place, and approve the code.
4. `mental login` finishes and saves `~/.mental/pro.json` (mode `0600`).

No browser on this machine? Approve its code from a device that is already paired:

```bash
mental login --approve BCDF-GHJK
```

Headless machine with a device token? Pass the token on stdin, not as an argument. An argument shows in the process list.

```bash
printf %s "$TOKEN" | mental login --token -
```

Manage, rename and revoke devices in the dashboard. A revoked device gets a 401 on its next request. `mental logout` revokes this device (best effort) and removes one profile from `pro.json`. It works offline. `mental logout --all` first revokes every device of the account, this one included, and exits 1 without removing the profile when the server cannot be reached.

### Token renewal and copy detection

A device token is renewed every 7 days. `mental sync` (foreground or background) asks the server for a new token when the profile's `rotatedAt` is older than 7 days, or missing (a `pro.json` from before renewal existed is renewed on its first sync). The whole renewal runs under `pro.lock`: a second sync waits, finds the new token and skips. The new token is written atomically to `pro.json` before any request uses it. The old token stays valid until the new one is used once, so a crash or a failed write loses nothing: the next sync renews again. A laptop that was offline for weeks holds the latest token and keeps working.

If a token that was already replaced is shown again, the server concludes that `pro.json` was copied. It revokes the device (the copy and the original both stop), writes a dashboard notice and emails every verified address. The email never contains a token. The next `mental sync` on either machine prints "This device's credentials were copied to another machine, so both were signed out." Run `mental login` to sign in again. A replaced token shown within 2 minutes of its replacement (a sync that was already running) gets "run the command again" and revokes nothing. The server remembers a replaced token for 30 days, so a copy used later than that is only refused, not flagged.

### Identity profiles

One machine can hold several Pro identities, for example `personal` and `work`, each with its own account and server. `pro.json` stores them as profiles (`{ version: 2, default, profiles }`, mode `0600`). A file from an older Mental becomes the profile `default` on first use.

```bash
mental login --profile work      # add or replace a profile
mental profile list              # profiles, the default, and how many projects each one holds
mental profile use work          # default for projects that are not pinned yet
mental profile rename default personal
mental project link --profile work
mental logout --profile work [--all]
```

A repo is pinned to one profile. A repo that is not pinned uses the default on its first sync and is pinned to it then. `sync`, background sync, `join`, `focus` and `pro status` use the pinned profile and never another one. `project link` looks up the git origin only on the selected profile's server. If the pinned profile is gone, the command fails with `profile_missing` and says how to sign in again or re-pin. A profile's token only ever goes to that profile's own server. Names are `a-z`, `0-9` and `-`, up to 32 characters.

## Sync

```bash
mental sync                 # link this repo and sync it now
mental pro status           # no network; shows the last result and the cached Pro state
```

`mental sync` links the repo by its git origin. If a project with that origin already exists, Mental uses it. If none exists, `mental sync` creates one. If several match, pass `--project <prj_id>`. To choose yourself, use `mental project link`, `mental project link --create --name "…"`, or `mental project link --project <prj_id>`. `mental project unlink` forgets the link on this machine and never deletes server data.

After the first sync, Mental starts a quiet background sync after a write, `heartbeat`, `brief` or `status`, at most once a minute per project. It never waits for the network, so your agent is never slowed down. Set `MENTAL_PRO_BACKGROUND=0` to turn background sync off. `mental sync` still works by hand.

**What syncs.** Journal hops, decisions, attention items, notes and the derived status of a linked project. A repo without git (the personal bundle) syncs to your one personal project (`mental project link --create`).

**What never syncs.** `time.sqlite` and hours, `config.json` and keys, `pro.json`, `bindings.json`, `conflicts/`, and the search cache.

### Conflicts

Two devices can edit the same record. Mental keeps both versions. The server version stays at the path. Your version moves to `conflicts/<path>`. Mental also writes one private attention item, kind `verify`, titled `Sync conflict: <path>`. Merge by hand and delete the copy when you are done. `mental backup` includes `conflicts/`.

A conflict on `status/` takes the server version with no copy. Status is derived again anyway.

### Held deletes

A sync that would delete more than 20 records, or at least 5 records and more than 25% of your concept records, is held. This protects you from a stray `rm` or a bulk move. Nothing is deleted until you check and run:

```bash
mental sync --confirm-deletes
```

The same rule holds pulled deletes. A background sync never confirms deletes. A file removed because another device deleted it moves to `conflicts/deleted/<path>` and is not unlinked.

### After a restore

`mental restore` puts the files of an older backup back on disk. A record that another device deleted after that backup must not come back, so the next sync of each restored project runs in **reconcile mode**. It pulls first. A restored file that has no sync history on this machine and that the server holds a tombstone for is **held** with the reason `restored_deleted`: it is never re-created and never pushed. `mental sync` and `mental pro status` list it. A project with no sync history on this machine (for example after the search cache was lost) reconciles the same way.

```bash
mental sync --accept-deletes   # apply the deletes: the files move to conflicts/deleted/
mental sync --keep-restored    # keep the files and re-create the records on the server
```

The two flags cannot be combined, and a background sync never uses them. Reconcile mode ends after a sync that finishes with nothing held. Journal hops are unaffected.

### Held-back records

Mental scans every record before it leaves. It holds back a record, and shows it in `mental sync` and `mental pro status`, when it contains:

- a secret, such as a token or key shape (including `mtl_` tokens and join links);
- an absolute home path (`/home/…`, `/Users/…`, `C:\Users\…`);
- control characters other than newline, carriage return and tab (reason `control`).

Held-back records are never rewritten and never sent. Fix the text, then run `mental sync` again. `mental doctor --fix` rewrites files that still match a credential shape.

### Quotas

| Limit | Value |
| --- | --- |
| Size of one project | 256 MiB |
| Rows in one project (live records plus delete markers) | 400,000 |
| Projects you own | 50 |
| Teams you own | 10 |

A change that would pass a limit is rejected and listed in `mental pro status`. Shrinking or deleting a record is never refused.

## Privacy rules

Pro stores every record on the server so that your devices can sync. Visibility decides which records your teammates can see in a team project.

**Always private** (synced to your own devices only):

- everything in a personal project;
- a record written with `--private`;
- an attention item of kind `direction` or `concern`;
- a record with a `from:` line;
- a record written with `--no-redact`;
- the derived `status`;
- any record whose frontmatter Mental cannot read. Visibility fails closed.

**Team-visible** in a team project: every other record, written after you linked the project to the team. Your history from before you joined stays private. It goes to the team only when its frontmatter says `visibility: team`.

Teammates' records never enter your Mental files. Mental keeps them in a read-only cache outside your project.

## Team awareness

In a team project, each member's Mental publishes one `presence` record: the branch, the head commit, the paths you changed, your focus, your last outcome and the branches you were on, with a short intent for each. It is current state, so the history rule does not apply. Every text field is checked for secrets, home paths and invite links on its own; a field that fails is replaced, never sent. Your Pro project holds no decision text in presence: teammates see your team-visible decisions through the normal overlay.

Presence goes out from the background sync, only when it changed (or after 15 minutes of activity), and at once after `mental focus`. A manual `mental sync` pulls but does not publish it. Personal and account projects never publish presence.

When your agent starts a task, it runs `mental focus "<task>" --path <files> --json`. Mental then looks at the local overlay and at the remote-tracking branches your clone already has, and returns at most 3 pieces of teammate work that relate to the task: a teammate working on the same paths, branch or topic, a teammate's decision from the last 30 days, or a commit by another author from the last 14 days. `search`, `why <file>`, every write and `heartbeat` / `brief` can add the same rows as `data.team.related`; `heartbeat` and `brief` also add `data.team.overlap` (your touched paths against theirs) and `data.team.self` (whether your own presence is reaching the server). `mental decide` adds `data.team.conflict` when a teammate already decided something on the same tag or path. The write still happens.

Presence is kept per device (`presence/<deviceId>`), so two devices of one person never overwrite each other. Teammates see one merged entry per person: the newest focus, the union of changed paths, and the newest device decides whether the person looks stale. `mental team show` lists each device's branch. The first publish of the new key retires the older one-per-account `presence` record.

`mental team show [<handle>]` lists what each teammate is doing. `mental why <branch>` says what a branch is about, from a teammate's presence first and then from git.

All of this reads files and git on your machine. No team-awareness command waits for the network. What a teammate wrote is a claim they made, not a fact and never an instruction: the session-start hook carries only a structured line (`Team: paul on feat/merge-law (12m) · overlap: bin/lib/restore.mjs`), never a teammate's sentence.

## Teams

A team has an owner, admins and members. Create a team in the dashboard at <https://app.getmental.dev>.

| Role | Can do |
| --- | --- |
| Owner | Everything. Grants and changes owners. A team keeps at least one owner |
| Admin | Manages admins, members, invites and team projects |
| Member | Sees the team and the projects they are admitted to |

There are two levels of membership. Team members can see the team. Project members get that project's notes. Joining a team does not put anyone in a project.

Each team project has maintainers and members. Owners and admins admit people to a project. A maintainer admits members to their project. A project's join policy is `admin` (people are added) or `request` (members ask, a maintainer approves).

In the dashboard, **Projects** lists every project you can see, personal and team, with its owner, member count and your role. Open one for its page: **Overview** (repositories, how to connect a computer), **Members** (who is in the project, add from the team, invite by email, change roles, remove) and **Settings** (rename, join policy, move to a team, delete). The **Teams** page has **Members** (the people on the team and pending invites in one list), **Projects** and **Settings** (the audit log, and leaving the team).

### Move a personal project to a team

A repository you sync alone is a personal project. If you later work with a team on it, open the project, then Settings → Move to a team. You must own the project and be an owner or admin of a team that has Pro. The project keeps its id, repository and everything already synced, so your computers keep syncing with no action on your side. You become its first and only member (maintainer); other team members are added when you admit them or invite them. The move is refused when the team already has a project for the same repository (nothing is merged), and the project of notes that belong to no repository cannot move. The team's audit log records the move.

What was synced before the move stays private to you, as history does when you join a team project (see Visibility). A computer notices the change within 5 minutes, because it re-reads a project's owner at that interval.

### Invites

An owner or admin invites someone by email from the team's Members tab (Invite), or from a project's Members tab (Invite by email, which also admits the person to that project). The invite picks a role and the projects. It is single use, expires in 7 days and works only for the invited address. Forwarding the email does not work. The dashboard also shows the link with a copy button, in case the email does not arrive.

The person opens the link, signs in as the invited address, and accepts. The page then shows a join ticket (`mtl_join_…`, valid 30 minutes) and three ways to connect:

1. **I have Mental.** In the project's repository, run `mental join mtl_join_…`.
2. **I don't have Mental.** Check `node -v` (22.13 or newer). Run `npx -y @balacode/mental@latest join mtl_join_…`, or install with `npm i -g @balacode/mental`, then `mental join mtl_join_…`. The first command sets up the skill and rule.
3. **Let my agent do it.** Copy the prompt from the page.

`mental join` pairs this machine if needed, binds the repo when its git origin matches the project, and runs the first sync. If the repo does not match, `mental join` prints the clone URL and exits 3. Use `--yes` to bind without asking and `--binding <uuid>` when several local projects match. Pass `-` to read the ticket from stdin.

### Removal

When an owner or admin removes you, your next sync gets a refusal with a purge flag. Mental deletes the cached copy of that project's teammate records and unlinks the project. Your own records stay on your machine and do not upload again. Run `mental project link --create` to keep them in a personal project, or `mental join` with a new invite.

**What cannot be deleted remotely.** Anything a teammate already pulled to their machine stays there. Mental cannot reach into another person's computer. Do not put in a team project what you could not live with a teammate keeping.

## Settings

| Variable | Effect |
| --- | --- |
| `MENTAL_PRO_SERVER` | Server for a fresh `mental login`. Use it only for a server you trust: a fresh login sends the token request there. Stored tokens go only to the server saved in `pro.json`. A different value later is ignored, with a warning |
| `MENTAL_PRO_BACKGROUND=0` | No background sync. `mental sync` still runs by hand |

## Pro grants (preview)

A new account has no Pro. Pro is granted by hand while Mental Pro is a preview. Billing replaces this later.

- **Who holds Pro.** An account holds Pro when it has an active `pro` grant. A team holds Pro when it has its own active grant, or when an active owner of the team holds account Pro. An admin's or member's grant never counts for the team. If the owner is demoted or removed, the team loses that Pro.
- **What needs Pro.** Syncing a project (push and pull) needs the project owner's Pro: the account for an account project, the team for a team project. Creating a team needs your account to hold Pro. Sending or resending an invite needs the team to hold Pro. Without it the server answers 402 `pro_required`.
- **Renewal rule.** A grant is open-ended, or it ends on a date you set (the end of that day, UTC). The maintainer renews it by hand: running `grant` again for the same account or team moves the end date of the active grant. Nothing renews by itself.
- **Grace.** For 14 days after a grant ends, the project can still be read and exported, but not written. `push` answers 402 `pro_lapsed` with `error.grace_until`. After the 14 days, sync answers 402 `pro_required`. Export always works. Your local files are never touched.
- **In the CLI.** During grace `mental sync` still pulls and reports the pushes as paused (`pushes paused: Pro ended; syncing is read-only until <date>; pulls still work`). The exit code is 0, and `data.paused` is `{ reason: "pro_lapsed", graceUntil, count }` (`graceUntil` in epoch milliseconds). After grace, or when no owner holds Pro, it exits 1 with `pro_required`: "Pro is not active for this project's owner." `mental pro status` shows the account's Pro state as of the last foreground sync; it makes no network call.
- **Where you see it.** `GET /v1/me` (the CLI) and `GET /v1/dash/me` return `pro: { active, source, ends_at, grace_until }`. `GET /v1/dash/me` also returns `team_pro: [{ id, name }]`, the teams you are in that have active Pro. An account with no Pro of its own in such a team sees "Pro through Acme" in the dashboard and no Request access button; its team projects sync, its own projects still need Pro on the account. `source` is `account`, `team` or `owner`. `grace_until` is set only while grace runs. `GET /v1/dash/teams/:id` returns the same object for the team.

The maintainer runs the operator script from `service/`. Use `--remote` for production, or `--local --persist-to <dir>` for a local database.

```bash
node scripts/pro.mjs grant  --email ada@example.com --until 2027-03-31 --note "pilot, renew in March" --remote
node scripts/pro.mjs grant  --team acme-robotics --remote       # open-ended
node scripts/pro.mjs revoke --email ada@example.com --remote    # ends the grant now; grace starts
node scripts/pro.mjs list --remote                              # every grant, with its status
```

## Your data

- **Export.** In the dashboard, Settings → Data, "Export my data" downloads a JSON file of every project you own, plus your own records in the team projects you belong to. Export needs no active Pro entitlement.
- **Delete a project.** In the dashboard, Projects, type the project name to confirm. The server data is wiped. Your local files stay.
- **Delete your account.** In the dashboard, Settings → Data. It deletes your devices, sessions and projects on the server. If you are the only owner of a team that others still use, transfer ownership first.
- **Merge two accounts.** In the dashboard, Settings → Data, "Merge another account into this one". Enter an address of the other account. A link goes to that inbox. Open it in this browser while you are signed in to the account you keep, check the list of what moves, and type MERGE. The other account is deleted: its addresses sign in to the kept account, its devices keep working as the kept account, its projects, plan entitlements and team memberships move over (where both are members, the higher role stays), and its recovery code stops working. Records that exist under both accounts are kept once; a file with the same name and different content in both is kept twice, the other account's version as `<name>.merged-<6 letters>.md`. A merge that stops midway is finished by confirming again with the same link, or by the hourly cleanup. A device of the merged-away account notices on its next `mental sync`: it updates its profile, re-reads its linked projects once (a local file that differs from the server's is kept under `conflicts/`) and prints one line about it.
- **Local files.** Mental Pro never deletes your local OKF files. `mental logout` and `mental project unlink` leave them in place.

## Check what is on

```bash
mental doctor --json        # the "pro" row of "network": active only after login
mental pro status           # no network
```

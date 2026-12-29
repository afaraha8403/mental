# Team sync

Team sync lets teammates on a `github.com` repository read each other's decisions, journal entries, notes, and attention items. There are no teams to create and no email invites: GitHub roles decide who can take part, and each person joins on their own.

## Who can do what

Your role on GitHub decides, and there is no second list of roles in Mental. Maintain counts as Write, and Triage counts as Read. Mental normally rechecks access after 10 minutes. If GitHub cannot answer, Mental can use a previous answer for up to an hour.

| Action | GitHub role | Extra requirement |
| --- | --- | --- |
| Turn team sync on | Write or Admin | Active repository plan, Mental GitHub App and an unarchived repository |
| Join and read | Write or Admin | Team sync is on and the repository plan is active or in its 14-day grace period |
| Share notes | Write or Admin | You joined, the repository plan is active and the repository is not archived |
| Leave, or take your notes back | Any, or none | Nothing |
| Turn team sync off | Admin | Nothing |
| Remove a person, or confirm a new owner | Admin | Nothing |

People with only Read or Triage access cannot join or read team sync. Once an admin turns team sync off, only an admin can turn it back on.

## Set up and join team sync

```mermaid
flowchart LR
  accTitle: Steps to turn on and join team sync
  accDescr: Install the Mental GitHub App with a repository plan, turn on team sync, have each teammate join on the web, and run mental sync on each computer.
  A[App and plan ready] --> B[Turn on team sync]
  B --> C[Each person joins]
  C --> D[Sync each computer]
```

### Turn team sync on

Check that the repository is on `github.com` and is not archived. It needs the [GitHub sign-in and app](github.md) and an active [repository plan](plans.md). Open the repository at `https://app.getmental.dev`, open the **Team** tab, and select **Turn on team sync**. Turning team sync on for the first time shares nobody's notes.

### Join on the web

Each teammate joins on the **Team** tab. Neither the CLI nor an agent can join for you. A team sync holds at most 50 people.

When Ben runs `mental sync` in `acme/shop` before joining, Mental tells them team sync is available:

```bash
mental sync
```

```text
synced shop (prj_5Q99VcgWRNZVt4qSLWdU): pushed 0, pulled 0
linked: created
acme/shop has team sync, and you have not joined. Nothing of yours is shared. Run `mental team join` to look at it.
```

Run `mental team join` to open the **Team** tab, or use `--no-open` to print the link. If Mental does not know the repository yet, the link opens **Repositories** instead. Select the repository, then **Team**.

```bash
mental team join --no-open
```

```text
Team sync of acme/shop: https://app.getmental.dev/repositories/repo_p7pvhGobj5daThDB2ja8/team
A person joins or leaves on that page. After you join, run `mental sync` here, so that new notes are shared.
```

Read both lists on the **Team** tab, then select **Join team sync**.

![The Team tab in the web app showing Join team sync with lists of what the team gets and what stays private](../../website/public/docs/app-team-join-light.webp)

### Sync each computer after you join

Joining on the web is not enough. Run `mental sync` on **each** computer you use for that repository.

> [!WARNING]
> After the first sync under your new membership, each computer automatically shares eligible new records and [what you work on](awareness.md). That first sync can run in the background. Older records stay unshared unless you select them.

## How one note reaches the team

Your notes sync to your own space first. When a note qualifies for team sync, the server copies it to the repository's team space. Teammates pull it into a read-only cache outside their `~/.mental` project files.

```mermaid
sequenceDiagram
  accTitle: Path of one shared note from Ada to Ben
  accDescr: Ada's computer pushes a new note to Ada's own space. The server copies team-eligible notes to the repository team space, and Ben's next sync pulls a read-only copy.
  participant A as Ada's computer
  participant O as Ada's space
  participant T as Team space
  participant B as Ben's cache
  A->>O: Pushes new note
  O->>T: Copies if team-eligible
  B->>T: Runs mental sync
  T-->>B: Pulls read-only copy
```

Teammates never edit your files, and their shared notes never enter your project folder. When Ada syncs after Ben shares a decision, Mental updates the cache:

```bash
mental sync
```

```text
synced shop (prj_m6JwqYRE81xOH5kGWNeJ): pushed 0, pulled 0
teammates: 1 record(s) stored, 0 removed (read-only cache outside your project files)
```

In the web app, the **Notes** tab has your notes and those of your teammates in one list, with the author. Choose a person above the list to see only their notes.

Your own notes can have a badge. **Shared** means that the team gets the note, and **Private** that you marked it so. A note with no badge is only yours. **Shared earlier** means that you left the team sync or lost access, and the team still has the version from before. Your later changes to that note do not reach the team until you share it again.

![The Notes tab of a repository in team sync, with notes of two people and the badge Shared](../../website/public/docs/app-team-notes-light.webp)

## What stays private

Editing an older note in place does not start sharing it. If you rename it and change its title and text, Mental can see a new note. Mark it private first. These records stay in your own space:

- Any record written with `--private`, or with `visibility:` set to anything other than `team`.
- Attention items of kind `direction` or `concern`.
- Records with `--from` (`from:`) or `--no-redact` (`redact: false`).
- Records whose frontmatter Mental cannot parse, and journal day files marked private.
- `status/current.md`, your personal project, and all other repositories.

To keep one new decision private while in team sync, pass `--private`:

```bash
mental decide --title "Draft retry ideas" --body "Check with Ben first." --status open --tag payments --private
```

Mental strips T3 Code thread links from frontmatter and automatic journal references in team copies. Links you type in the body can still reach teammates.

## Share older notes

> [!CAUTION]
> Read the notes before you share them. Your team reads the whole text, and the list shows only titles. Look for money, hours, clients and people. You can take a note back later, but a teammate can have copied it by then.

> [!WARNING]
> The web app shares the version on the server. Run `mental sync` first, so that your newest edit is there. `mental team share` syncs by itself, and refuses a record whose newest edit did not reach the server.

- **Web app:** on **Team**, select **Show my older notes** and tick individual records, including journal entries. For two records, select **Share 2 notes with the team**.
- **Terminal:** run `mental team share` with file paths or journal dates (`YYYY-MM-DD`). It syncs first and selects the whole day for each date.

```bash
mental team share decisions/2026-12-26-use-idempotency-keys-for-payments.md notes/the-payment-sandbox-needs-tls-1-2.md
```

```text
shared with the team of acme/shop: 1
not shared: notes/the-payment-sandbox-needs-tls-1-2.md (marked private)
```

The list and the command leave out everything under [what stays private](#what-stays-private). The command names the reason, for example `a concern stays private`.

Mental refuses records marked private on the server. Removing the mark can share a previously shared note again.

![The Team tab after joining, showing team members, older notes sharing, Leave team sync, and Turn off team sync](../../website/public/docs/app-team-light.webp)

## Take a note back or leave team sync

### Take one note back

Add `visibility: private` to a note's frontmatter or delete the file, then run `mental sync`. Check that the change reached the server. Marking a note private keeps it in your own space and queues removal of the team copy.

To withdraw shared journal entries, set `visibility: private` on the whole day and sync. Editing a shared entry can send its new text to the team. Deleting an entry locally does not remove it from the server or the team.

### Leave team sync

On the **Team** tab, select **Leave team sync**, then choose what happens to notes you already shared:

- **Leave them with the team** (preselected): past shared notes stay in the team space.
- **Take them back:** removes the notes you shared from the team space.

![The Leave team sync panel showing the Leave them with the team and Take them back choices](../../website/public/docs/app-team-leave-light.webp)

Leaving removes your presence from the team space. Your computers clear teammates' copies when they next sync with the service. If you leave notes with the team, leaving does not make them private.

### Take notes back after you leave

After leaving or losing GitHub access, open **Team**. Under **Notes you shared before**, select **Take my notes back**. This needs no plan or GitHub access while your synced project remains linked to the repository. If you are still a member, this also ends your membership.

> [!NOTE]
> A teammate can read a downloaded note until their computer receives the withdrawal. Mental cannot erase manual copies.

## Admin actions

A GitHub Admin sees three extra controls on the **Team** tab:

- **Remove:** stops new downloads and sharing, blocks rejoining, and leaves a notice in their web app (no email). Choose **Keep them for the team** or **Delete them for the team**. GitHub access does not change. Select **Let join again** to let them rejoin on their own.
- **Turn off team sync:** stops team sync for everyone. **Keep them on the server** also keeps the members, for when it is turned on again. **Delete the notes of the team** is permanent, and everyone must join again.
- **Continue team sync:** after a transfer, an admin who joined or voluntarily left can keep the team notes. Other admins must select **Delete the old team notes and continue** to proceed.

## What happens when team sync stops

Your own local files stay untouched in every case. The table describes teammates' copies on your computer when sync reaches the service. A pause does not withdraw notes you already shared.

| What happened | Copies (own plan) | Copies (repository plan only) | Way out |
| --- | --- | --- | --- |
| You left or were removed | Deleted on next sync | Deleted on next sync | Rejoin or ask an admin |
| Lost GitHub Write access | Deleted on next sync | Deleted, own sync stops | Regain Write on GitHub |
| Team sync turned off | Deleted on next sync | Deleted on next sync | Ask an admin to turn it on |
| GitHub sign-in ended | Deleted on next sync | Deleted, own sync stops | Sign in at `app.getmental.dev` |
| Repository plan ended (first 14 days) | Stay, sharing pauses | Stay, sharing pauses | Renew repository plan |
| Repository plan ended (after 14 days) | Deleted on next sync | Deleted, own sync stops | Renew repository plan |
| App suspended | Stay, nothing new arrives | Deleted, own sync stops | Unsuspend the app |
| App removed | Stay if GitHub notified Mental of removal. Deleted if an access check denies access instead | Deleted, own sync stops | Reinstall the app |
| Repository has a new owner | Stay, nothing new arrives | Stay while GitHub confirms Write and the plan still covers you | An admin confirms the owner |
| Organization asks for single sign-on | Stay, nothing new arrives | Deleted, own sync stops | Sign in to the organization |
| GitHub cannot answer and no usable access check remains | Stay, nothing new arrives | Stay, own sync pauses | Wait and retry |

## Less common cases

### Notes waiting to reach the team

If `mental sync` prints `N of your note(s) have not reached the team yet`, the notes are in your own space. Mental retries automatically when sharing resumes. If a withdrawal is still waiting, teammates may still see the old copy.

### Several projects for the same repository

If your account has several Mental projects linked to the same GitHub repository, only the oldest project takes part in team sync.

### GitLab and GitHub Enterprise Server

Own sync works with any git remote, including GitLab and GitHub Enterprise Server. Team sync requires `github.com`.

## Where to go next

- [See what teammates do](awareness.md): see what teammates work on and warn before conflicting decisions.
- [GitHub sign-in and app](github.md): app installation, permissions, and organization approval.
- [Plans and limits](plans.md): repository plans, grace periods, and the 256 MiB team limit.
- [Sync problems](troubleshooting.md): fix joining, sharing, and access errors.

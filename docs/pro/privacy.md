# Privacy and security

Without sync, Mental keeps your records on your computer. It can still check npm for updates and send record text to an optional [decision model](../decide.md).

> [!WARNING]
> Mental Pro sync is not end-to-end encrypted. Connections use HTTPS in transit, and our server stores synced note text in readable form. Service operators with database access can read synced records.

This page explains the technical details. The [Privacy notice](https://getmental.dev/privacy) and the [Terms and Conditions](https://getmental.dev/terms) are the legal texts.

## Who can read your notes

- **Your own synced notes:** your paired computers and the Mental service. Anyone signed in to your web account can export the full text, including private notes.
- **Shared team notes:** members who joined and have GitHub write or admin access can download full copies while team access is active. Leaving or taking notes back cannot undo a manual copy.
- **The web app at `app.getmental.dev`:** a browser that is signed in to your account can search and read your notes in full. It can also read what your teams share with you.
- **T3 Code thread links:** Mental removes them from frontmatter and automatic journal references in team copies. Links you type in the body can still reach teammates.

## What leaves your computer

`mental login` uploads no notes. `mental sync` and `mental project link` can send the project name and git origin, even without a plan. Linked projects, including your personal project, can sync in the background. `mental team share` runs a sync first.

| When | What Mental sends or records |
| --- | --- |
| Device pairing | Device name, platform, shortened IP address and country |
| Own sync | Daily journal entries, decisions, attention items, notes and `status/current.md`, including private records, commit IDs and paths recorded in them |
| Repository picture | `mental sync` sends one small icon, logo or favicon that git tracks in the repository, when there is one. People who joined its team sync can see it |
| Each use of a device token | When the server last saw that computer, to within 10 minutes |
| Team sync | [Eligible records](team.md#what-stays-private) and [presence](awareness.md), including commit subjects, file names, focus, tags, plan path and recent branches |

`--private` keeps a record out of team sync, not your own sync. Apart from that one picture, Mental does not sync repository files. It also does not sync diffs, time tracking, configuration, caches or conflict copies. Text you put in a record can still reach the server.

Before upload, Mental scans records and file names for keys, tokens, `.env` values, passwords and common home paths. The scan does not change your files or catch every secret or path. Holding back an edit does not remove an earlier copy from the server or team. See [Records held back as a possible secret](sync.md#records-held-back-as-a-possible-secret).

## Where data is stored and how long

Mental Pro runs on Cloudflare Workers. Cloudflare D1 stores account metadata. Cloudflare Durable Objects store synced records separately for each project and team space.

| Data | Storage | Kept |
| --- | --- | --- |
| Account, notice email, encrypted GitHub tokens, devices, memberships, account plans and access requests | Cloudflare D1 | Until removed or you delete your account |
| The picture of a repository | Cloudflare D1 | Until a sync replaces or removes it, or the project is deleted |
| Your synced records | Cloudflare Durable Object, one per project | Until deleted. Removing a journal entry locally does not delete it from the server |
| Shared team copies | Cloudflare Durable Object, one per repository | Until withdrawn or deleted. Leaving can keep past copies |
| Presence | Team space, one record per device | Until replaced, you leave, an admin removes you or the team space is deleted |
| Browser sessions: user agent and shortened IP | Cloudflare D1 | Valid for 30 days unless ended sooner. Cleanup removes expired sessions about a day later |
| Device login codes, with request network and country | Cloudflare D1 | Valid 10 minutes, removed about a day later |
| Sign-in attempts | Cloudflare D1 | Valid 10 minutes, removed hourly |
| Wrong device-code attempts: IPv4 address or IPv6 prefixes. Export counts by account ID | Cloudflare D1 | About 1 day |
| Dashboard notices | Cloudflare D1 | 90 days after you read them. Unread notices expire after 90 days, except security notices, which stay until read |
| Hashes of replaced device tokens | Cloudflare D1 | 30 days |
| Request logs: request ID, time, kind of request, result, counts, errors, and the IDs of the account, device, project and repository. No IP address, email address, token, note title or note text | Cloudflare Workers Logs | Up to 7 days |
| Unused repository and installation metadata | Cloudflare D1 | Eligible for cleanup after 90 days if no longer linked to other data |

Deletion markers keep the record key, author and device IDs, but not the body. Mental normally removes them after 30 days. A marker can stay longer while a team withdrawal waits for confirmation.

## Security controls

- Device tokens and browser session tokens are stored on the server only as SHA-256 hashes.
- Mental encrypts GitHub tokens at rest with AES-GCM and uses them to contact GitHub. It does not send them to the CLI or browser.
- Mental tries to restrict `~/.mental/pro.json` to your user account. If login warns about permissions, fix them or run `mental logout`.
- Sync tries to renew device tokens after 7 days. Reuse of a retired token triggers the [copied credentials alarm](devices.md#copied-credentials-alarm) after a 30-minute grace period, while its hash remains.
- Browser cookies use `Secure`, `HttpOnly`, and `SameSite=Lax`. The web app enforces HTTPS, blocks framing, and sets a content security policy.
- Profile pictures come from GitHub (`avatars.githubusercontent.com`). Your browser asks GitHub for them, without a referrer. A repository picture is served so that no script in it can run.
- Incoming GitHub webhooks require a valid signature.
- Security emails come from `no-reply@getmental.dev` when Mental has a verified notice address. They contain no tokens or sign-in links.
- Joining or leaving team sync requires a signed-in browser session, not just a paired device.

## The log on your computer

Mental Pro keeps a log of its requests and syncs in the Mental cache folder, `~/.cache/mental/pro-log.jsonl`. It holds times, IDs, counts and errors, and no tokens or note text. An error can name a file. Mental starts a new file at 1 MB and keeps one older file.

The log stays on your computer. `mental pro report` prints the last lines, so that you can send them when something fails. See [Report a problem](troubleshooting.md#report-a-problem).

## Export your data

Open **Settings → Data** at `https://app.getmental.dev/settings/data` and click **Export my data**.

![The Settings page on the Data tab showing Export my data and Delete account](../../website/public/docs/app-settings-data-light.webp)

Mental downloads `mental-export-YYYY-MM-DD.json` with account details, projects, synced record text and any remaining deletion markers. The export can include earlier versions of edited journal entries. Export works without a plan, up to 5 times per hour. It excludes teammates' notes.

## Delete synced notes of one repository

To remove one repository's synced notes from the server while leaving your local files untouched:

1. Open the repository in the web app and go to **Settings**.
2. Click **Delete synced notes**.
3. Type the Mental project name shown in the dialog and confirm. This is usually `shop`, not `acme/shop`.

Deleting synced notes removes your records for that repository on our server, withdraws everything you shared from it, and leaves its team sync. Local files on your computers stay intact.

The old link now gives `forbidden`. Run this on each computer:

```bash
mental project unlink
```

Run `mental sync` again only if you want to upload your local notes again.

## Delete your account

Open **Settings → Data**, type `DELETE`, and click **Delete my account**. This cannot be undone. Signing in with the same GitHub user later creates a new, empty account.

Mental blocks your sessions and devices first. It withdraws your team copies and deletes your projects, records, account, email address, GitHub tokens, sessions and device registrations. It also deletes notices, access requests and your account plan. If deletion fails partway through, an hourly job retries it.

What stays after account deletion:

- Local Mental files on your computers.
- Copies on teammates' computers until a sync receives the withdrawal. Mental cannot erase offline or manual copies remotely.
- The Mental app installation and authorized app entry on GitHub. Remove both in your GitHub settings.
- Repository plans, because they belong to the repository, and any team sync you turned on for others.
- Team deletion markers, normally for 30 days, and repository metadata as described above. Team spaces also retain your account ID to block late copies.
- Recent export counts with your account ID, until the next cleanup after one day.
- Deleted data in Cloudflare backups until those backups expire.

## Where to go next

- [GitHub sign-in and app](github.md): what Mental requests from GitHub and what it never reads.
- [Computers and profiles](devices.md): revoking a lost laptop and copied-credentials protection.
- [Back up and move](../backup.md): local backups that never touch a server.

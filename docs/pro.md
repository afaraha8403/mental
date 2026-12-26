# Mental Pro

Mental stays local and free on one computer. Mental Pro adds sync between your computers and optional team sync on GitHub repositories.

## Compare Free, your own sync, and team sync

| Feature | Free Mental | Own sync (account plan) | Team sync (repository plan) |
| --- | --- | --- | --- |
| Local notes, search, and agents | Yes | Yes | Yes |
| Sync across your computers | No (use [manual backup](backup.md)) | Yes, all repositories | Yes, this repository |
| Share notes with teammates | No | No | Yes, up to 50 people |
| GitHub App required | No | No | Yes (github.com only) |

Own sync works with any git repository and also with notes outside a repository. Team sync works only on a `github.com` repository with the Mental GitHub App installed, and each person joins on their own.

## What lives where

Your records stay as Markdown files on your computer. Mental Pro stores your synced records, including private ones, separately from the copies your team receives.

```mermaid
flowchart TD
  accTitle: Where your notes live in Mental Pro
  accDescr: Your laptop and desktop sync through your own space on the Mental server. Only notes you share copy into the repository team space, where teammates pull them into a read-only cache.
  A[Your laptop] --> O[Your own space]
  O --> D[Your desktop]
  O -->|shared only| T[Repository team space]
  T -->|read-only| B[Teammate's cache]
```

`mental login` sends device details, not notes. Once you link a project, Mental can sync it in the background. After you join team sync and sync that computer, it shares eligible new records automatically. We store synced records on our server as readable text, not end-to-end encrypted. See [Privacy and security](pro/privacy.md) for retention, export, and deletion.

## What it costs during the preview

Mental Pro is in preview and costs nothing to try. There is no payment page or billing setup yet.

Two kinds of plans exist:

- **Account plan:** covers your own sync across all your repositories. Sign in at `https://app.getmental.dev` and select **Request access**.
- **Repository plan:** covers team sync on one GitHub repository, and also covers own sync on that repository for everyone who can push to it. There is no button for a repository plan during the preview, so ask the maintainer of Mental to add your repository.

A maintainer turns Pro on by hand. Mental sends no email or notice when access starts. Reload the web app and check the repository's **Plan** tab to see which plan covers it.

## What stays free without Mental Pro

Everything in local Mental works without an account and never contacts a Mental server. You can copy a project to another computer by hand with [Back up and move](backup.md). Even without Pro, `mental focus` and `mental why` read recent commits by other authors from your local git clone.

## Where to go next

- [Set up sync](pro/start.md): install the preview, connect two computers, and run your first sync.
- [How sync works](pro/sync.md): what syncs, conflicts, deletes, and held-back secrets.
- [Share with your team](pro/team.md): turn on team sync, join, share notes, and manage access.
- [See what teammates do](pro/awareness.md): what teammates see while you work and what your agent reads.
- [The web app](pro/app.md): tour of every page in `app.getmental.dev`.
- [GitHub sign-in and app](pro/github.md): sign-in, permissions, and organization approval.
- [Computers and profiles](pro/devices.md): manage connected computers and multiple accounts.
- [Plans and limits](pro/plans.md): plans, grace periods, and project quotas.
- [Privacy and security](pro/privacy.md): storage, redaction, retention, export, and deletion.
- [Sync problems](pro/troubleshooting.md): fixes for sign-in, sync, and team errors.

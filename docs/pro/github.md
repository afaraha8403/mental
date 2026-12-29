# GitHub sign-in and app

Mental uses GitHub to sign you in and verify your access to repositories. With an account plan, you can sync your own notes without installing the Mental GitHub App on a repository.

GitHub plays two separate roles in Mental Pro:

| Part | Required for | Not required for |
| --- | --- | --- |
| GitHub sign-in | Creating an account and signing in at `https://app.getmental.dev` | Local Mental without Pro |
| The Mental app on GitHub | Team sync, repository plans, and listing repositories before your first sync | Syncing your own notes with an account plan |

## Sign in with GitHub

Open `https://app.getmental.dev` and click **Continue with GitHub**. Finish authorization within 10 minutes in the same browser.

![The Sign in page at app.getmental.dev with a Continue with GitHub button and a note that Mental never reads code](../../website/public/docs/app-sign-in-light.webp)

Mental links your account to your numeric GitHub user ID, so changing your GitHub username or email keeps the same Mental account. At sign-in, Mental reads your primary, verified GitHub email address for security notices and ignores `@users.noreply.github.com` addresses. To update that notice address, change your primary verified email on GitHub and sign in again.

A browser session lasts 30 days and does not extend when you use the web app. Clicking **Sign out** ends only the current browser. To sign out of every browser, open **Settings → Sign-in & security** and click **Sign out everywhere**.

## What Mental asks GitHub and what it never reads

Mental asks GitHub for only five things:

- Your GitHub user profile.
- Your email addresses, to pick your primary verified address for security notices.
- The Mental app installations that you can see.
- The repositories inside those installations.
- One repository's name, owner, archived state, and your repository role.

Mental does not request code, file contents, diffs, commits, issues or pull requests from GitHub. It checks repositories with your GitHub access. The CLI can still send [local git metadata](awareness.md), including file names and commit subjects. GitHub shows the app permissions before you agree.

Mental maps GitHub repository roles to three levels: `Admin` maps to admin, `Maintain` and `Write` map to write, and `Triage` and `Read` map to read.

## Install the Mental app on one repository

Install the Mental app on `acme/shop` when you want team sync, a repository plan, or visibility in **Repositories** before your first sync.

1. Open **Repositories** in the web app and click **Add repositories**.
2. Choose the GitHub user or organization that owns `acme/shop`.
3. Select **Only select repositories** instead of **All repositories**.
4. Pick `acme/shop`, review the permissions that GitHub shows, and approve the installation.

**Repositories** also lists your own synced projects and repositories from other installations you can access. An installation owner can change the selection, suspend the app or uninstall it in GitHub settings.

## Organization approval and single sign-on

### An organization owner must approve the app

If GitHub lets you request installation, an organization owner must approve it. Your own sync can continue with an account plan. Mental sends no notice when an owner approves the request, so click **Refresh** on **Repositories** after approval.

When another person installs the app, your list can stay old for 10 minutes. If the **Team** tab says **Team sync needs the Mental app**, click **Check again**.

### Single sign-on (SSO)

If GitHub requests a new SAML session, **Repositories** displays a single sign-on banner. Sign in to the organization on GitHub, using the link if shown, then click **Refresh** in Mental.

While SSO is unverified, team sync pauses. With an account plan, your own sync continues and teammates' copies stay. With only a repository plan, Mental stops your own sync and clears teammates' copies on the next refused sync.

## When your GitHub sign-in ends

If you revoke Mental in your GitHub authorized apps, or if your GitHub authorization expires, Mental can no longer verify your GitHub access.

- **With an account plan:** your own sync continues. Team sync stops, and your next sync deletes teammates' copies from this computer.
- **With only a repository plan:** your own sync stops with `Pro is not active for this project`, and your next sync deletes teammates' copies.

To restore access:

1. Open `https://app.getmental.dev` and click **Sign in with GitHub again**.
2. Run `mental sync` on your computer.

Your own local notes stay intact. Teammates' copies return when you sync with access restored.

## Suspend, remove, or transfer a repository

Mental updates access when it receives a GitHub notification. Otherwise it can reuse an access check for 10 minutes, or up to 60 minutes during a GitHub outage. The table describes what happens when your computer next syncs with the service.

| Change on GitHub | With an account plan | With only a repository plan |
| --- | --- | --- |
| App suspended | Own sync continues. Teammates' copies stay, and no new ones arrive | Own sync stops. Teammates' copies are deleted |
| App removed from repository | Own sync continues. Copies stay if GitHub notified Mental of removal. An access denial instead deletes them | Own sync stops. Teammates' copies are deleted |
| Repository deleted on GitHub | Own sync continues without the team link. Teammates' copies are deleted | Own sync stops. Teammates' copies are deleted |
| Repository archived | Own sync continues. Team notes stay readable, and nothing new shares | Own sync continues. Team notes stay readable, and nothing new shares |
| Repository transferred to new owner | Own sync continues. Team sync stops until an admin confirms | Own sync continues while plan and write access stay. Team sync stops |
| Write access removed | Own sync continues. Teammates' copies are deleted | Own sync stops. Teammates' copies are deleted |

After an owner unsuspends the Mental app on GitHub, click **Refresh** on **Repositories** so Mental checks again.

## Less common cases

### Confirming a new owner after a transfer

When Mental detects that `acme/shop` has a new owner, it stops team sync and shows **Team sync stopped**. Mark sensitive notes `--private` even during a pause. A computer can upload local changes after sharing resumes.

- On the **Team** tab, an admin selects **Continue team sync**. If they are a member or left the team, existing members stay joined.
- An admin who never joined or is still marked **Removed** must also select **Delete the old team notes and continue**. This deletes the previous team space. Everyone must join again.

### GitHub Enterprise Server and GitLab

Own sync works with any git remote address, including GitHub Enterprise Server and GitLab. Team sync and repository plans work only for repositories on `github.com`.

## Where to go next

- [The web app](app.md): tour of every page and badge.
- [Share with your team](team.md): roles, joining, sharing, and admin actions.
- [Sync problems](troubleshooting.md): fixes for GitHub sign-in, SSO, and access errors.

# The web app

Use `https://app.getmental.dev` to sign in, approve computers, manage team sync, and export or delete your data. The **Notes** tab shows titles and metadata, not note bodies.

The left menu holds **Repositories**, **Devices**, **Settings**, and **Sign out**. On narrow screens, open it with the **Menu** button. The top bar shows your account plan badge on every page except the Plan pages, plus security notices until you mark them read. The header also has a **Docs** link and a light or dark theme button.

| Status bar badge | What it means |
| --- | --- |
| Pro | Your account has active Pro, or a repository plan covers one or more repositories |
| Pro ended | Your account plan ended. Own sync is read-only for 14 days unless a repository plan covers it |
| No Pro | No active plan appears here. Check the repository's **Plan** tab for read-only access or click **Request access** |

You can export your own full note text, but you cannot edit or delete individual notes in the web app. To read your notes in a browser, run `mental dashboard` on your computer. See [The local dashboard](../dashboard.md).

## Sign in

Open `https://app.getmental.dev` and click **Continue with GitHub**. GitHub is the only sign-in method. A browser session lasts 30 days and does not extend when you use the app.

![The Sign in page at app.getmental.dev showing the Continue with GitHub button and a note that Mental never reads code](../../website/public/docs/app-sign-in-light.webp)

See [GitHub sign-in and app](github.md) for what Mental reads from GitHub.

## First visit and Get started

Your first visit opens **Repositories** with a **Get started** checklist. It has three steps: install the preview build, connect a computer with `mental login`, and run `mental sync` in a repository.

![The Repositories page before setup, showing the three Get started steps above a list of repositories](../../website/public/docs/app-start-light.webp)

The checklist disappears when you have a connected computer and a server project, even if the project is empty. Click **Refresh** to reload your list from GitHub, or **Add repositories** to install the Mental app on more repositories.

## Approve a computer

When you run `mental login`, the terminal gives you an 8-letter code. Open `https://app.getmental.dev/device` or click **Enter the code** in the checklist, enter the code, and check the details before you click **Approve**.

![The Approve a device screen showing the code, unverified device name, platform, network, country, warnings, and Approve or Deny buttons](../../website/public/docs/app-connect-light.webp)

Check the device name, platform, network, and country. Click **Deny** if someone else sent you the code or page. See [Computers and profiles](devices.md) for headless pairing and device management.

## Repositories and their badges

The list includes repositories available through the Mental app and your own projects. **Your notes** means a project exists, even if it has no records yet.

![The Repositories page after syncing acme/shop, with Your notes shown above repositories that have No notes yet](../../website/public/docs/app-repositories-light.webp)

A **Filter** field appears when the list reaches 10 repositories. Mental caches the list for 10 minutes and refreshes at most once every 10 seconds when you click **Refresh**. Mental fetches up to 3,000 repositories from GitHub and also lists your synced projects.

| Badge | Meaning |
| --- | --- |
| Team sync | Team sync is on for this repository and you joined |
| Team sync: not joined | Team sync is on and you have not joined |
| Team sync stopped | A new owner, removed app, or deleted repository stopped team sync |
| Archived | The repository is archived on GitHub |
| App suspended | A GitHub owner suspended the Mental app |
| App not installed | You sync this repository, but the Mental app is not installed on it, or you have no access to it |
| No access on GitHub | You were in its team sync, and GitHub says that you cannot push to it now |

A person whom an admin removed from team sync sees no team sync badge on that row.

## Inside a repository

Click a repository such as `acme/shop` to open its four tabs: **Notes**, **Team**, **Plan**, and **Settings**.

### Notes

The **Notes** tab lists titles, kinds, status, and timestamps, 50 per page with **Show more**. The four kinds are `Journal`, `Decision`, `Attention`, and `Note`. It never displays note text.

![The Notes tab of acme/shop listing synced titles, kinds, timestamps, and status badges without note bodies](../../website/public/docs/app-notes-light.webp)

Before you join team sync, the tab shows your own titles only. After you join, a **Mine** and **Team** switch appears. Under **Mine**, a note can show **Shared**, **Shared earlier**, **Private** or no badge. [Join team sync](team.md) explains them. Under **Team**, each row shows the kind, the date, and who wrote it.

Your own titles remain available after a plan ends. Team titles require team read access.

### Team

The **Team** tab controls team sync for that repository. Turning it on requires GitHub write access and an active repository plan. Only an admin can turn it back on after an admin turns it off.

![The Team tab of acme/shop showing membership status, older notes ready to share, the People list, Leave team sync, and Turn off team sync](../../website/public/docs/app-team-light.webp)

GitHub repository admins can also remove a member, or let a removed member join again. They can confirm a new owner after a transfer, or turn team sync off for everyone. Admins see a **Removed** badge next to removed members. See [Share with your team](team.md).

### Plan

The **Plan** tab shows whether this repository has its own plan and shows your account's plan status. Mental hides repository plan details when you lack write access on GitHub.

![The Plan tab of acme/shop showing the This repository card and Your account card](../../website/public/docs/app-plan-light.webp)

See [Plans and limits](plans.md) for how account and repository plans differ.

### Settings

On GitHub repositories, **Settings** shows the app installation status and your role when known: `Read`, `Write`, or `Admin`. If you have a synced project, the tab also shows **Delete synced notes**. See [Privacy and security](privacy.md#delete-synced-notes-of-one-repository) before you delete synced notes.

## Devices

Open **Devices** to inspect every computer paired with your account. Each card shows its platform, how it was approved, and when it was created.

![The Devices page listing two connected computers with Rename, Revoke, and Revoke all devices controls](../../website/public/docs/app-devices-light.webp)

You can rename a connected computer, revoke one computer, or revoke all computers at once. Revoked computers stay in the list with a **Revoked** badge. Mental also shows **Credentials copied** if it detected reuse of a retired token. See [Computers and profiles](devices.md).

## Settings

Open **Settings** for four account tabs:

- **Profile:** set a display name of 1 to 40 characters, shown next to your GitHub handle on the **Team** tab.
- **Sign-in & security:** check your GitHub account and notice email, or select **Sign out everywhere**. **Notices** lists up to 50 unread notices, with security notices first.
- **Plan:** check your account plan. If it is not active, you can also see repository coverage.
- **Data:** export your synced records as JSON or delete your account permanently.

![The Settings page on the Data tab showing Export my data and Delete account](../../website/public/docs/app-settings-data-light.webp)

See [Privacy and security](privacy.md) for what export includes and what account deletion removes.

## Where to go next

- [Set up sync](start.md): connect your first computer and sync your first repository.
- [GitHub sign-in and app](github.md): permissions, organization approval, and single sign-on.
- [Sync problems](troubleshooting.md): common error messages from the CLI and web app.

# The web app

Use `https://app.getmental.dev` to read and search your notes and those of your team, approve computers, manage team sync, and export or delete your data. You cannot edit or delete one note there. Write with Mental on your computer.

![The Home page with the state of everything in one line, what needs an answer, what happened and who is at work](../../website/public/docs/app-home-light.webp)

## Find your way

The sidebar has four pages: **Home**, **Notes**, **Repositories** and **Devices**. Below them are the repositories that you sync, up to 14, the one with the newest note first. An orange number says how many items need an answer there. On a phone, the four pages are at the bottom of the screen.

Your profile picture at the foot of the sidebar opens a menu with **Settings**, **Docs** and **Sign out**. Next to it is the button for a light or dark theme. On a phone, both are at the top.

To go anywhere from the keyboard, press `Ctrl K`, or `⌘ K` on a Mac. Then type the name of a page or a repository, or words from a note. Press `Enter` to open the first match. `/` does the same on each page without its own search.

The signs are the ones of the CLI:

| Sign | Meaning |
| --- | --- |
| 📓 | Journal |
| 🎯 | Decision |
| 🚦 | Attention item |
| 📝 | Note |

People have a round picture, which is their profile picture on GitHub. When somebody changes it there, it changes here within a few minutes. Repositories have a square one. See [the picture of a repository](#the-picture-of-a-repository).

When your plan is missing or ended, a line at the top says so:

| Badge | What it means |
| --- | --- |
| No Pro | No plan is active. Click **Request access**, or check the **Plan** tab of the repository |
| Pro ended | Your account plan ended. Own sync is read-only for 14 days unless a repository plan covers it |

A security notice also shows there until you read it. A computer that you connected from this browser is only a calm line. Click **Review** if you did not do it, or **Dismiss**.

## Sign in

Open `https://app.getmental.dev` and click **Continue with GitHub**. GitHub is the only sign-in method. A browser session lasts 30 days and does not extend when you use the app.

![The Sign in page at app.getmental.dev showing the Continue with GitHub button and a note that Mental never reads code](../../website/public/docs/app-sign-in-light.webp)

See [GitHub sign-in and app](github.md) for what Mental reads from GitHub.

## Home

Your first visit opens **Home** with a **Get started** checklist. It has three steps: install the preview build, connect a computer, and run `mental sync` in a repository. **With your agent** has a prompt that lets your coding agent do them. **By hand** has the commands.

![The Home page before setup, showing Get started with the prompt for a coding agent](../../website/public/docs/app-start-light.webp)

The checklist goes away when a computer is connected and a repository syncs. Then **Home** shows:

- **The state in one line:** what is new since your last visit, how many items need an answer, and how many teammates are at work.
- **Needs an answer:** open decisions and attention items, also those of your team.
- **What happened:** the newest notes of all your repositories, by day. **New** marks what a teammate wrote since your last visit in this browser.
- **At work now:** what each teammate worked on in the last 3 days, with the branch and the agent.
- **Activity:** how many notes there are for each day of the last 12 weeks. A phone does not show it.
- **Repositories:** the ones with the newest notes. They show only when the sidebar does not.

## Approve a computer

When you run `mental login`, the terminal gives you an 8-letter code. Open `https://app.getmental.dev/device` or click **Enter the code** in the checklist, enter the code, and check the details before you click **Approve**.

![The Approve a device screen showing the code, unverified device name, platform, network, country, warnings, and Approve or Deny buttons](../../website/public/docs/app-connect-light.webp)

Check the device name, platform, network, and country. Click **Deny** if someone else sent you the code or page. See [Computers and profiles](devices.md) for headless pairing and device management.

## Notes

**Notes** has every note that you synced, and what your teams share with you. Choose a note to read its full text. On a wide screen, the list and the note stand side by side.

![The Notes page with the list on the left and a decision open on the right](../../website/public/docs/app-notes-light.webp)

To find a note:

- **Search** looks in the title, the tags and the text. Every word must be in the note. The app marks the words that it found.
- **Journal**, **Decisions**, **Attention** and **Notes** show only that kind. You can choose more than one.
- **Filter** has the person, the repository, the status and the tag. **Clear filters** removes all of them.

Press `j` for the next note and `k` for the previous one.

The address of the page holds your search, your filters and the open note. You can keep it as a bookmark. The list loads 50 notes at a time. Click **Show more** for the next ones.

### Use a note somewhere else

- **Copy link** copies the address of the note. It gives nobody new access: a teammate reads the note only when you share it with the team and they joined the team sync. Before they join, the page asks them to.
- **Copy for agent** copies the note as text, with its repository, author, next step and files. Paste it into your coding agent to go on from there.

### Answer an open item

You cannot answer in the web app, because your notes live on your computer. An open decision or attention item has the button **Copy to answer with an agent**. Paste the text into your coding agent. It helps you decide, and the text names the `mental` command that records the answer. The web app shows the answer after the next `mental sync`.

Only the author can close an item. For an item of a teammate, the text asks your agent to record your answer as a decision of your own.

### See decisions and attention items as a board

Click **Board** to see decisions and attention items in one column for each status. Choose a card to read it over the board. Press `Esc` to close it.

![The board with a column for each status of decisions and attention items](../../website/public/docs/app-board-light.webp)

## Repositories and their badges

The list has the repositories with the Mental app, and your own projects. The ones that you sync come first, the one with the newest note at the top. Each shows its people, the newest note, what is open, the number of notes by kind, and what is new this week.

![The Repositories page with synced repositories first and others below](../../website/public/docs/app-repositories-light.webp)

Use **Find a repository** and the buttons **All**, **Synced**, **Team sync** and **Not synced** to narrow the list. **Refresh** reloads it from GitHub. **Add repositories** installs the Mental app on more repositories. Mental caches the list for 10 minutes and refreshes at most once every 10 seconds. It fetches up to 3,000 repositories from GitHub and also lists your synced projects.

### The picture of a repository

A repository shows its own icon when it has one. Mental asks GitHub for no code, so `mental sync` finds the icon on your computer and sends it. It looks for a file with a name such as `icon`, `logo` or `favicon` that git tracks. The file must be an SVG, PNG, WebP or ICO of at most 128 KB and about square. The one nearest to the root of the repository wins.

`mental sync` prints the file that it sent:

```text
repository picture: public/favicon.svg
```

Without an icon, the repository shows the picture of its owner on GitHub, or its first letter. Teammates who joined the team sync see your icon when they have none of their own.

The small mark on the corner says where the code is: GitHub, GitLab, Bitbucket, Codeberg, Gitea, or git for another server.

### Badges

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

Click a repository such as `acme/shop` to open its five tabs: **Overview**, **Notes**, **Team**, **Plan** and **Settings**. The address uses the repository, so you can send it to a teammate. It opens the same tab and view, after sign-in if needed, with what they can see: their own notes, and the team's notes after they join the team sync.

The button next to the name opens the code on GitHub, or on the service where it is.

### Overview

**Pick up here** shows the next step from the newest journal entry. Click **Copy for agent** to continue the work in your coding agent.

![The Overview tab of acme/shop with the next step, what needs an answer, the number of notes and who is at work](../../website/public/docs/app-repository-light.webp)

Below it are the items that need an answer and the newest notes. The side shows the number of notes of each kind, the last 12 weeks, who is at work, and the last decisions.

### Notes

The **Notes** tab has the same search, filters and board as the page **Notes**, for this repository only. In a team sync it has your notes and those of your teammates in one list. Choose a person under **Filter** to see only theirs.

Your own note can show **Shared**, **Shared earlier**, **Private** or no badge. [Team sync](team.md#how-one-note-reaches-the-team) explains them.

Your own notes stay readable after a plan ends. Team notes need team read access. If the app cannot get them, it says why.

### Team

The **Team** tab controls team sync for that repository. Turning it on requires GitHub write access and an active repository plan. Only an admin can turn it back on after an admin turns it off.

![The Team tab of acme/shop with the people, older notes ready to share, Leave team sync, and Turn off team sync](../../website/public/docs/app-team-light.webp)

GitHub repository admins can also remove a member, or let a removed member join again. They can confirm a new owner after a transfer, or turn team sync off for everyone. Admins see a **Removed** badge next to removed members. See [Share with your team](team.md).

### Plan

The **Plan** tab shows whether this repository has its own plan and shows your account's plan status. Mental hides repository plan details when you lack write access on GitHub.

![The Plan tab of acme/shop showing the This repository card and Your account card](../../website/public/docs/app-plan-light.webp)

See [Plans and limits](plans.md) for how account and repository plans differ.

### Settings

On GitHub repositories, **Settings** shows the app installation status and your role when known: `Read`, `Write`, or `Admin`. If you have a synced project, the tab also shows **Delete synced notes**. See [Privacy and security](privacy.md#delete-synced-notes-of-one-repository) before you delete synced notes.

## Devices

Open **Devices** to inspect every computer paired with your account. Each card shows its platform, how it was approved, when it was connected and when Mental last saw it. That time can be up to 10 minutes old.

![The Devices page listing two connected computers with Rename, Revoke, and Revoke all devices controls](../../website/public/docs/app-devices-light.webp)

You can rename a connected computer, revoke one computer, or revoke all computers at once. Revoked computers stay on the page in a closed list below the others. Mental also shows **Credentials copied** if it detected reuse of a retired token. See [Computers and profiles](devices.md).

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

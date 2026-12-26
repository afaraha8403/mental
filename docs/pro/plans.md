# Plans and limits

Mental Pro is in preview with no pricing or checkout. This page compares account and repository plans, explains what happens when a plan ends, and lists sync limits.

## Account plan vs repository plan

Local Mental is always free and needs no plan. Sync requires either an account plan or a repository plan that covers `acme/shop`.

| Plan | Who it covers | What it includes | Which repositories |
| --- | --- | --- | --- |
| Account plan | Your Mental account | Sync across your computers, with no team sync | Every repository you sync, plus your personal notes |
| Repository plan | Everyone with GitHub write or admin access | Team sync on that repository, plus own sync there for each person with write access | That one `github.com` repository, one project per person |

A repository plan requires the Mental app on that GitHub repository and confirmed write or admin access. Your own sync works there whether you joined team sync or not.

![The Plan tab of acme/shop showing This repository and Your account plan cards](../../website/public/docs/app-plan-light.webp)

Check a repository's **Plan** tab for both plans. `mental pro status` reports the last known status of your account plan only.

## Request access during the preview

Without an active plan or a grace period, the top bar shows **No Pro**. The preview has no prices, no payment screen, and no card fields.

- **Account plan:** click **Request access** in the top bar or under **Settings → Plan**. If a repository plan hides the button, check the **Plan** tab of an uncovered repository. You can have one open request per account. A maintainer turns Pro on manually. Mental sends no email or notice when it starts, so reload the web app to check.
- **Repository plan:** there is no button in the web app. The **Team** tab asks you to contact the maintainer of Mental to add `acme/shop` during the preview.

## What happens when a plan ends

Ending a plan does not delete server records. Your own sync stays active if another plan covers the project. Only the repository plan covers team sync.

```mermaid
flowchart LR
  accTitle: What happens when a Mental Pro plan ends and returns
  accDescr: When the last applicable plan ends, sync is read-only for 14 days. Then it stops until a plan returns.
  A["Active<br/>Full sync"] --> B["First 14 days<br/>Read-only"]
  B --> C["After 14 days<br/>Stopped"]
  C --> D["Plan returns<br/>Resumes"]
```

### Day 0 to day 14: read-only

Mental sends no email or notice when a plan ends. **Pro ended** describes an account plan in its grace period. An active repository plan can keep the top bar badge at **Pro**.

- **Own sync:** pulls still work, and local writes wait on your computer. When there are changes to upload, `mental sync` exits with status 0 and prints `pushes paused: Pro ended` with the deadline.
- **Team sync:** shared notes stay readable and teammates can still join, but nobody can share new or older notes.

### After day 14: sync stops

After 14 days, the top bar shows **No Pro** if no other plan applies. The two kinds of sync stop separately:

- **Own sync:** if no plan covers the project, `mental sync` exits with status 1 and prints `Pro is not active for this project`.
- **Team sync:** when the repository's grace period ends, each computer deletes teammates' copies on its next sync. An account plan does not prevent this.

### Always available without a plan

Even long after a plan ends, you still have full access to:

- All local Mental files on every computer.
- Your own **Notes** title list in the web app, not the team's list.
- **Export my data** and **Delete my account** under **Settings → Data**.
- **Delete synced notes**, leaving a team sync, and taking back notes you shared.

### When the plan returns

When a plan becomes active again, run `mental sync`. Queued local writes can upload. When the repository plan returns, members stay joined and can download teammates' copies again.

## Limits

Mental refuses changes that would exceed a limit. You can still delete records or make smaller edits. A quota refusal does not delete local files.

| Item | Limit |
| --- | --- |
| Projects per account | 50 |
| Personal projects per account | 1 |
| Git remote addresses per project | 20 |
| Project name length | 100 characters |
| Size of one project, including deletion markers | 256 MiB |
| Size of one team space, including deletion markers | 256 MiB |
| Live records in one project or team space | 200,000 |
| Total rows including deletion markers | 400,000 |
| Size of one record | 1 MiB |
| Record path length | 512 characters |
| People in one team sync | 50 |
| Repositories fetched from GitHub per list refresh | 3,000. The web app also lists your synced projects |
| Data exports | 5 per hour |
| Read-only window after a plan ends | 14 days |
| Deletion markers kept on the server | Normally 30 days. Pending team withdrawals can extend this |
| Login code lifetime | 10 minutes |
| Device name length | 64 characters |
| Display name length | 40 characters |
| `mental focus` text and tags | 500 characters, 200 shared with teammates, and 10 tags |
| Unread notices shown in the web app | 50 |
| Download in one sync run | 1,000 pages or 256 MiB. Run `mental sync` again to continue |

## Where to go next

- [The web app](app.md): where to view your plan badges and status.
- [How sync works](sync.md): how records travel and what never leaves your computer.
- [Share with your team](team.md): how repository plans power team sync.
- [Sync problems](troubleshooting.md): fixing `Pro is not active for this project` and quota errors.

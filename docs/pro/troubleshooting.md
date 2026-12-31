# Sync problems

Find the message that `mental` or the web app printed, why it happened, and what to run next. Counts, paths, names, dates and IDs in the examples will vary. For local problems, see [Troubleshooting](../troubleshooting.md).

## Check what went wrong first

Run `mental sync` in the repository to see the full message. Run `mental pro status` for the last result, even offline:

```bash
mental sync
```

```bash
mental pro status
```

`mental heartbeat` shows one problem on its `Sync` line and hides one or two brief network failures. Run `mental sync` for sync errors. For presence errors, check `data.team.self.lastError` in `mental heartbeat --json`.

## Report a problem

When a message does not help you, send us a report. Run this in the repository that has the problem, soon after it happened:

```bash
mental pro report
```

The report holds versions, IDs, counts, the last sync and the last 60 lines of the [log](privacy.md#the-log-on-your-computer). It holds no tokens, email address or note text. An error can name a file, so read the report before you send it.

Some messages end with a reference, such as `Reference: req_k3v9x0q2m7ab4cde`. It names one request in the log of our server. Add it to your message, with what you did and the time.

Our server keeps its log for up to 7 days.

## Sync says "Pro is not active for this project"

When sync stops because no active plan covers `acme/shop`, `mental sync` exits with status 1 and prints:

```text
Pro is not active for this project. Nothing was synced.
Pro is not active for this project. Ask for it at https://app.getmental.dev. Local files are untouched.
```

Open `https://app.getmental.dev` to see which cause applies:

| What you see in the web app | Cause | What to do |
| --- | --- | --- |
| **No Pro** in the top bar and no coverage on the repository's **Plan** tab | No active plan, or 14 days passed since the plan ended | Click **Request access** for an account plan, or ask the maintainer for a repository plan |
| Banner saying your GitHub sign-in ended | GitHub authorization expired or was revoked, and only the repository plan pays for your sync | Click **Sign in with GitHub again**, then run `mental sync` |
| Banner saying the Mental app is suspended | A GitHub owner suspended the app, and only the repository plan pays for your sync | Ask an owner to unsuspend it on GitHub, click **Refresh**, then run `mental sync` |
| Banner asking for single sign-on | Your organization requires a fresh SAML SSO session | Sign in to the organization on GitHub, click **Refresh**, then run `mental sync` |
| **App not installed** in **Repositories** or `Read` on repository **Settings** | The app is not on the repository, or you have only read access on GitHub | If someone installed the app a moment ago, click **Check again** on the **Team** tab. Otherwise, reinstall the app, restore write access on GitHub, or request an account plan |

During the 14-day read-only period, `mental sync` exits 0. If you have changes to upload, it prints a line like this:

```text
pushes paused: Pro ended; syncing is read-only until 2027-01-07 UTC; pulls still work. 1 record(s) wait to be sent when Pro is active again.
```

Pulls still work during those 14 days. Run `mental sync` when a plan returns to send queued changes. See [Plans and limits](plans.md).

## Sign in and connect a computer

### CLI messages from `mental login` and `mental logout`

| Message | Cause | Fix |
| --- | --- | --- |
| `Login was denied in the browser.` | Somebody clicked **Deny** on the approval screen | Run `mental login` again |
| `The login code expired before it was approved.` | More than 10 minutes passed | Run `mental login` again |
| `--approve needs the code shown on the other device, like BCDF-GHJK.` | The code was not 8 letters | Re-enter the 8-letter code (the dash is optional) |
| `Log in on this machine first.` | You ran `--approve` on a computer that is not signed in | Run `mental login` on this computer first |
| `Unknown or expired code` | The code was mistyped or expired | Run `mental login` on the other computer for a fresh code |
| `This request was already handled` | The code was already approved or denied | Run `mental login` on the other computer again |
| `Too many unknown codes. Try again later.` | Too many wrong codes came from your network | Wait 10 minutes and try again |
| `--token must look like mtl_dev_ plus 32 letters or digits.` | The supplied token does not match the device token format | Pipe a valid token with `mental login --token -`, or pair with `mental login` |
| ``That token was not accepted. Use `mental login` to pair again.`` | The token is revoked or unknown | Run `mental login` without `--token` |
| `Not logged in to Mental Pro.` | No saved sign-in exists on this computer | Run `mental login` |
| `unauthorized` / ``Run `mental login` again.`` | This computer was revoked or its token is no longer valid | Run `mental login` |
| ``This device's credentials were copied to another machine, so both were signed out. Run `mental login` to sign in again.`` | Two machines synced with the same `~/.mental/pro.json` file | Check **Devices** for unknown machines, then run `mental login` on each computer separately |
| `Another Mental run just renewed this device's sign-in while this one was working. Nothing was lost; run the command again.` | Two commands overlapped during the 7-day token renewal | Run the command again |
| `Could not revoke the account's devices: Could not reach https://app.getmental.dev (timed out).` | `mental logout --all` could not reach the server | Retry when online, or click **Revoke all devices** on **Devices** |

### Web app messages during sign-in or device approval

| Message in the web app | Fix |
| --- | --- |
| `That is not a valid code. It has 8 letters, like BCDF-GHJK.` | Check your typing and submit again |
| ``We could not find that code. It may have expired. Check it, or run `mental login` again.`` | Run `mental login` again for a new code |
| ``This request was already handled. Run `mental login` again if you still need to sign in.`` / ``This request has expired. Run `mental login` again.`` | Run `mental login` again for a new code |
| `Too many attempts. Wait a few minutes and try again.` | Wait up to 10 minutes and try again |
| `GitHub sign-in cancelled` | Click **Back to Mental** and authorize on GitHub |
| `This sign-in expired` | Start sign-in again in the same browser and finish within 10 minutes |
| `GitHub did not answer` | Wait a minute and try signing in again |
| `This account is not available` | Account deletion has not finished yet. Wait for cleanup before creating a new account |
| `GitHub sign-in did not finish` | Click **Back to Mental** and start again from the same browser |

## Link a repository or switch profiles

| Message | Cause | Fix |
| --- | --- | --- |
| `This directory is not bound to a Mental project.` | You ran a team command before Mental created a project here | Run `mental sync` inside the repository first |
| ``Project is not linked yet. Run `mental sync` once in the foreground.`` | Background sync ran before the first foreground sync | Run `mental sync` in the repository |
| `This project has no git origin, so Mental cannot match it to a Pro project.` | The repository has no `origin` remote | Run `mental project link --create`, then `mental sync` (on other computers use `mental sync --project prj_…`) |
| `No Pro project has the origin github.com/acme/shop.` | No server project matches this remote yet | Check the profile and origin before creating a project with `mental project link --create` |
| `2 Pro projects match github.com/acme/shop.` | Two server projects share the same git remote | Run `mental sync --project prj_…` with the project ID you want |
| **No access on GitHub** in **Repositories** | You were in the team sync, and you cannot push to the repository now | Ask its owner to let you in again, then click **Check again** on the **Team** tab. If you can still push to it, the Mental app is gone from the repository |
| `This device cannot see the Pro project prj_Max1mRT6wLqkXI2xOKTN.` | The project ID belongs to another account or has a typo | Check the ID with `mental pro status` on a synced computer, or link with `--profile` |
| `The personal bundle can only link to a personal project.` / `A repo cannot link to the personal project.` | `--project` points to the wrong kind of project | Use a repository project ID inside a repository and a personal ID outside one |
| `This folder is not in a git repository, so there is nothing here to sync.` | You ran `mental sync` outside a repository | Go to the folder of your repository and run it there. To sync the notes that you keep outside repositories, run `mental project link --create` once, then `mental sync` |
| ``This account already has a personal project. Run `mental project link` without --create.`` | A personal project already exists on this account | Run `mental project link`, then `mental sync` |
| `forbidden` / `This device has no access to that project.` | Synced notes were deleted in the web app, or the project belongs to another account | Check the account first. Run `mental project unlink`, then `mental sync` only if you want to upload local notes again |
| `An account can own at most 50 projects` | You reached the 50-project limit | In the web app, open a repository that you no longer sync, then click **Settings → Delete synced notes** |
| `The Mental Pro profile "work" is not on this machine (this project is pinned to it).` | The pinned profile was logged out or never added here | Run `mental login --profile work`, or run `mental project link --profile default` |
| `No Mental Pro profile named work.` / `A profile named work already exists.` | Unknown profile name or duplicate target name | Check names with `mental profile list`, or run `mental logout --profile work` first |

## Sync records, conflicts, deletes, and quotas

| Message | Cause | Fix |
| --- | --- | --- |
| `conflicts: 1 — your version is under conflicts/, see the "Sync conflict" attention item(s)` | Two computers edited the same file before syncing | Compare the file with `conflicts/`, keep what you want, delete the copy, resolve the attention item, and run `mental sync` |
| ``9 delete(s) held back, not sent. Run `mental sync --confirm-deletes` if you meant to delete them.`` | Many local files disappeared at once | Run `mental sync --confirm-deletes` if intended. Otherwise [restore the files](sync.md#deletes-and-why-mental-sometimes-waits) |
| ``pull_deletes_held: 9 delete(s) from other devices not applied here. Run `mental sync --confirm-deletes` to apply them (the files move to conflicts/deleted/).`` | Another computer deleted many files | Run `mental sync --confirm-deletes` on this computer to apply the deletes |
| `held back notes/vendor.md (restored_deleted) — restored from a backup, but another device deleted it` | A restored file matches a server deletion marker | Run `mental sync --keep-restored` to keep all held files, or `mental sync --accept-deletes` to move them to `conflicts/deleted/` |
| `--accept-deletes and --keep-restored cannot be used together.` | Both restore flags were passed together | Pick one flag and run `mental sync` again |
| `held back notes/vendor.md (secret-prose) — never sent` / `held back 2026-12-26 15:01 (home-path) — never sent` | The upload scan found a possible secret or home path | Edit the file and run `mental sync`. Earlier server copies can remain |
| `quota exceeded: 1 record(s) not stored on the server (keys notes/vendor.md); local files untouched` | A change would exceed a [project limit](plans.md#limits) | Reduce the project size or record count and run `mental sync`. Deletion markers count toward the row limit |
| `rejected by server or invalid: 1` / `rejected notes/vendor.md (collision)` | A record was rejected during upload or download | Check the reason. For a name collision, rename the file on the source computer and run `mental sync` |
| ``pull stopped early (limit); run `mental sync` again to continue`` | One pull reached 1,000 pages or 256 MiB | Run `mental sync` again to continue |
| ``pull stopped early (stalled); run `mental sync` again to continue`` | The server reported more changes but the pull made no progress | Retry `mental sync`. If it stalls again, check `mental pro status` for errors |
| `The folder with your teammates' notes could not be emptied. The next sync tries again.` | Another program locked a file in the cache folder | Close the program holding the file and run `mental sync` |

## Team sync and sharing

### CLI messages from `mental team` and `mental sync`

| Message | Cause | Fix |
| --- | --- | --- |
| ``acme/shop has team sync, and you have not joined. Nothing of yours is shared. Run `mental team join` to look at it.`` | Team sync is on for `acme/shop` and you have not joined | Run `mental team join` to open the **Team** tab, join if you want, then run `mental sync` on each computer |
| `You have not joined the team sync of this repository.` | You ran `mental team share` before joining | Run `mental team join`, join in the web app, then run `mental sync` before sharing |
| `This repository has no team sync.` / `Team sync is not on for this repository.` | Team sync is off or the repository is not on `github.com` | Turn team sync on in the **Team** tab (needs a repository plan on `github.com`) |
| `not shared: notes/the-payment-sandbox-needs-tls-1-2.md (marked private)` | The server record contains a privacy marker | Review [what stays private](team.md#what-stays-private) before changing the marker |
| `not shared: … (a concern stays private)`, or `direction`, `from:` or `--no-redact` as the reason | Mental never shares these records, also when nobody marked them private | Write a new note with the part that the team can read |
| `not shared: notes/missing.md (not found on the server)` | There is no record with this path | Check the path with `mental list` |
| ``not shared: notes/vendor.md (the text here is not on the server; `mental sync` says why)`` | Your newest edit was held back, refused, or is waiting. Mental does not share an older text instead | Run `mental sync`, fix what it names, and run `mental team share` again |
| `status/current.md is not a note, a decision, an attention item or a journal day.` | The argument is not a shareable record | Pass a path like `decisions/use-idempotency-keys.md` or a date `YYYY-MM-DD` |
| `There is no journal for 2026-12-20.` | The journal file is missing for that date | Check `journal/` for the exact date and retry |
| `1 of your note(s) have not reached the team yet (on their way)` / `1 note(s) that you took back are still with the team (Mental tries again soon)` | A copy or withdrawal is pending | Wait and sync again. Open **Team** if the message says `the team's space is full` or `team sync is stopped` |
| `team sync of acme/shop: Your GitHub sign-in ended. Sign in again.` | Mental cannot verify GitHub access | Click **Sign in with GitHub again** in the web app |
| `No team sync here (or not synced yet): nothing to show.` | You have not joined, lost access, or have not synced since joining | Join on the **Team** tab and run `mental sync` |
| `Nothing from a teammate called ben yet.` | Wrong handle or Ben has not synced presence yet | Check the GitHub handle and run `mental sync` |
| `Team    your teammates do not see what you do now: …` | The last upload of your current work failed. The line ends with the reason | Fix the reason. The next background sync tries again. Your notes are not affected |

### Web app messages on Repositories, Team, and Data

| Message in the web app | Cause and fix |
| --- | --- |
| Banner saying your GitHub sign-in ended | Click **Sign in with GitHub again**, then run `mental sync`. Until then, only an account plan keeps your own sync running. In either case, a sync that detects the expired sign-in clears this computer's copies of teammates' notes |
| `The Mental app is suspended for acme.` | Ask a GitHub owner to unsuspend the Mental app in GitHub settings, then click **Refresh** |
| `acme asks for a new single sign-on session before GitHub shows its repositories.` | Click **Sign in to acme on GitHub** if shown, or sign in directly on GitHub. Then click **Refresh** |
| `GitHub did not answer. Try Refresh in a minute.` | Wait a minute and click **Refresh**. The banner can also show the last successful check |
| `This repository has a new owner, so team sync stopped.` | Ask a GitHub admin of the repository to open the **Team** tab and confirm the new owner |
| `You cannot use team sync here now` | Confirm you have write or admin access on GitHub and that the Mental app is installed on the repository |
| `This team sync is full. At most 50 people can join it.` | Ask a repository admin to remove an inactive member before someone else joins |
| `An admin turned team sync off. Only an admin can turn it on again.` | Ask a GitHub admin of the repository to turn team sync on again |
| `Repository not in your list` | Your GitHub access ended, the Mental app was removed, or the URL is wrong. A copied link from a teammate opens when you can see that repository. Check **Repositories** |
| `Join the team sync first` | Someone sent you a link to a note. Join on the **Team** tab. The note opens if its author shares it with the team |
| `You cannot open this note` | The note was deleted, or its author keeps it private or does not share it. Ask the author to share it |
| `At most 5 exports per hour. Try again later.` | Wait an hour before exporting again under **Settings → Data** |

## Network, locks, disk, and CLI version

| Message | Cause | Fix |
| --- | --- | --- |
| `Could not reach https://app.getmental.dev (timed out).` | The request timed out | Check your connection and run `mental sync` later. Local files are untouched |
| `Your access to this repository cannot be confirmed now. Try again later.` | Mental needs GitHub to confirm access and has no usable cached answer | Wait for GitHub to recover and run `mental sync` |
| `Another Mental sync of this project is still running.` | Another sync held the project lock for more than 10 seconds | Wait a moment and run the command again |
| `Sync stopped:` followed by a local error and `Nothing was lost; the next sync continues.` | A local error occurred, such as a full disk | Fix the local error or free disk space, then run `mental sync` |
| `Check free disk space and that no other program holds the files in the Mental cache folder.` | The sync cache could not be updated | Free disk space and close programs locking files in the Mental cache folder |
| `Too many requests. Try again in a minute.` | Rate limit hit during login or approval | Wait a minute and try again |
| `Mental Pro server answered 500.` | Temporary server error | Wait a moment and run `mental sync` again |
| `Supported protocol versions: 1. Update Mental.` / `Update the CLI: npm i -g github:afaraha8403/mental` | The server does not support your CLI's protocol | During the preview, update from GitHub with `npm i -g github:afaraha8403/mental` |
| `Something went wrong` / `We could not load your account. Check your connection and try again.` | The web app could not load your account | Check your connection and click **Try again** |

## Where to go next

- [Troubleshooting](../troubleshooting.md): local Mental issues and `mental doctor` checks.
- [How sync works](sync.md): conflicts, held-back secrets, and mass-delete protection.
- [GitHub sign-in and app](github.md): GitHub permissions, organization approval, and SSO.
- [Computers and profiles](devices.md): lost laptops, copied credentials, and multiple accounts.

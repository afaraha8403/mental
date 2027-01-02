# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.18.0] - 2027-01-02

### Features
- Parallel session continuity: `mental journal`, `mental park`, and `mental handoff` record `Branch:` and linked worktree `Worktree:` names (never absolute paths) on journal hops, and `mental heartbeat` surfaces recent resume points per branch, worktree, or same-day host session (`data.sessions` in JSON and `Sessions` in plain text, with the current checkout marked first) so parallel sessions no longer hide each other's resume line.
- Low-effort backlog triage and idle maintenance: added `mental triage` (with `mental apply` `resolve` and `defer` plan operations) to surface evidence-backed closure proposals for clearly finished attention items without ever auto-closing records or closing merged-PR follow-ups; `mental list --type Attention` surfaces `closureProposal` hints; `mental heartbeat` prioritizes fresh items (< 30d) ahead of aged backlog noise and reports a compact `triage` summary; `mental reindex --idle` and `mental doctor --idle` provide fast, lock-safe, network-free incremental cache and triage refreshes for scheduled or idle timers.
- Trust, supersession, and evidence tracking: `mental decide` and `mental note` detect superseding prose at write time and return `proposeSupersede` hints without mutating older files; `search`, `show`, and `doctor` flag unlinked superseded decisions with `possibleSupersession` and rank current records first. Repeatable `--depends-on` (`file:`, `commit:`, `pr:`, `issue:`, or GitHub URL) records evidence dependencies and runs local, zero-network checks for missing files, live constant/setting drift, git file changes since anchor commit, reverted commits, and local PR merges; opt-in `mental doctor --check-remote` queries `api.github.com` using only `owner/repo` and number (never record text; documented in the privacy table). `search`, `show`, `list`, and `heartbeat` guardrails now serve `ageDays` and `lastChecked`. `scripts/eval-agent.mjs` adds `--large`, `--suite`, `--estimate`, and wrong-worse-than-unknown scoring.
- `mental search` now blends strict AND matches with stemmed, filler-stripped, and generic-synonym partial matches on multi-word plain-language queries using field-weighted BM25 + concept coverage (`data.blended`). Passing mentions in body prose no longer block answering decisions or notes, while keyword queries retain exact #1 precision and unanswerable queries stay gated. Pass `--rank` with an optional decision model (Jev) to rerank blended hits by relevance.
- Mental Pro web app: a new design. A sidebar holds the pages and your repositories, with the number of items that need an answer. **Home** starts with one line about what is new, what needs an answer and who is at work. Then it shows the open items, what happened by person, and the activity of the last 12 weeks.
- Mental Pro web app: each repository has an **Overview** that starts with **Pick up here**, the next step from the newest journal entry.
- Mental Pro web app: read and search your notes. A search looks in the title, the tags and the text of every repository, and of what your teams share. Filter by kind, person, repository, status and tag. The note opens next to the list, and `j` and `k` go to the next and the previous one. The address holds the search, the filters and the note, so Back and bookmarks work.
- Mental Pro web app: **Board** shows decisions and attention items in one column for each status.
- Mental Pro web app: press Ctrl K, or `/`, on any page to go to a page, a repository or a note.
- Mental Pro web app: **Copy for agent** copies a note as text for your coding agent. For an open item, the text also says how to record the answer.
- Mental Pro web app: Back returns to the place on the page where you were. The lists read new notes when you come back to the tab.
- Mental Pro web app: pictures. People have their GitHub picture, repositories have their own icon, and a small mark says whether the code is on GitHub, GitLab or another service. Journal entries, decisions, attention items and notes have the same signs as in the CLI.
- Mental Pro: `mental sync` finds the icon, logo or favicon that git tracks in the repository and sends it, at most 128 KB, so that the web app can show it. Teammates in the team sync see it, too. It is the only repository file that Mental sends.
- Mental Pro web app: the Devices page says when each computer was last seen.
- `mental auth login`, `mental auth logout` and `mental auth status` sign this computer in and out of Mental Pro and show the sign-in, as other CLIs do. `mental login` and `mental logout` stay as short forms.
- Mental Pro dashboard: "Get started" has a prompt to paste into your coding agent, which then installs, signs in and syncs. The steps by hand say where to run each command, and why the install comes from GitHub. The Repositories page says what "Add repositories" is for, and Settings says that your GitHub name is used when you set no display name.
- `mental pro report` prints what a person needs to look into a Mental Pro failure: versions, ids, counts, the last sync and the last 60 lines of a new log in the cache folder. It holds no token, email address or note text. The log also records background syncs, which have no screen, and the reason when this computer cannot write a record.
- Mental Pro: each answer of the server names its request (`X-Request-Id`), and the CLI and the web app show it as `Reference: req_…` when something fails on the server. The server writes one log line for each request, with ids, counts and the error. It no longer stores the full IP address, the city and the full URL of each visit in the log of Cloudflare.
- The website has a final Privacy notice and Terms and Conditions. The sign-in page of Mental Pro links to both. The website also stops storing the IP address and city of each visit in its log.
- Mental Pro dashboard: a page that stops working shows the error and a button to load it again. Before, it became blank.
- Failure memory, off by default: with `mental option failures on` and hooks on, Mental remembers which shell commands fail the same way in several Claude Code sessions. `mental failures` lists them, the heartbeat mentions them, and `mental distill` offers them as a possible note. It keeps one redacted error line per failure, in a cache file on your computer.
- `mental correct <record>` lists the current records and tracked documents that still repeat what a decision or note replaced. It changes nothing, and it leaves journals, retired records and changelogs as history. `mental supersede` points to it.
- `mental distill` finds lasting facts, such as limits and surprises, in your journal and in closed attention items. Your agent keeps the few that deserve a note, and `mental apply` writes them with a link to their source.
- `mental relink`, `mental retag` and `mental extract` work without a decision-model key. They print a plan with the candidates, your agent approves the right ones, and the new `mental apply <plan>` writes only those. An item is skipped when its file changed in the meantime, and a rejected item is not offered again. With a key they work as before, and `--plan` gives the plan.
- `mental confirm <file> [--by <name>]` records that a person checked a note or decision. `show`, `search` and `list` say so, and say when the text was edited after that. Agents run it only when a person tells them to. The file gets the `verified` field of the Open Knowledge Format, which other tools can read.
- `decide`, `note` and `confirm` accept `--until <day>` for a freeze or a workaround. After that day `heartbeat`, `brief`, `search`, `list`, `show` and `doctor` say that the record is past its date. The file gets the `stale_after` field of the Open Knowledge Format.
- `mental search` answers questions in plain words. When no record holds every word, Mental lists the records that hold some of them, best first, and says so (`data.partial` in JSON). Before, a sentence almost always returned nothing.
- A new decision, note or attention item that repeats an existing title says so (`data.similar`), without a decision model and without the network. The record is written as before.
- `--about <path>` on `decide`, `attention`, `note`, `journal`, `park` and `handoff` names the files a record explains, for `mental why`. Without it, Mental uses the changed files, as before.
- The documentation is new, on getmental.dev/docs and in `docs/`. It starts with a five-minute quickstart, has one page for each task, a page for each agent app, a full guide to Mental Pro (sync, team sync, the web app, GitHub, plans, privacy), and lists symptoms with their fixes. Diagrams show how things fit together.
- The docs site has a search (Ctrl K or `/`), copy buttons, tabs for each system, pictures in light and dark, and a Markdown version of each page for agents (`llms.txt`, `llms-full.txt`).
- `mental <command> --help` and `mental schema` describe every flag. Before, about 40 flags had no description. The help example of `heartbeat --fields` works now; it named a field that does not exist.
- Mental Pro team sync belongs to a GitHub repository now. There are no teams, invites or join tickets: whoever can push to the repository can turn it on, and each person joins for themselves on the Team page in the dashboard. Joining shares nothing that already exists, not even an old note that is edited or renamed later or that says `visibility: team`. Only what you write from then on goes to your teammates, and only when nothing in it asks for privacy. After a restore, a lost cache or a second join, Mental shares nothing on a guess.
- Mental Pro dashboard: the Team page of a repository. Turn team sync on or off, join, leave (and choose whether your notes stay), pick older notes to share, read what the team shares, and see who takes part. An admin can remove a person and let them back, and decides what happens when the repository gets a new owner.
- Mental Pro: `mental team join` opens the Team page of this repository. `mental team share <file|day>…` shares notes or journal days from before you joined, by name. `mental join` is gone.
- Mental Pro: what you write while you cannot push to the repository, or before an admin confirms its new owner, is not shared with the team later either. `mental team share` can share it by name.
- Mental Pro: a note that you delete or mark private is taken back from the team, also while team sync is stopped. `mental sync` says how many of your notes wait to reach the team or to be removed from it, and why team sync stopped.
- Mental Pro: teammates' notes go to a read-only copy under the cache folder, never into your own notes, and are never sent back. They are deleted at the next sync when you leave, when an admin removes you, or when you lose the right to push. `mental pro status` shows the repository, the state and the number of copies per person.
- Mental Pro sync is much lighter. A background sync with nothing to do makes one request and reads no Markdown file (before, it read every file twice). A foreground sync, and one background sync a day, still reads everything.
- Mental Pro sync works on slow connections. Requests get time that fits their size, large uploads are split again after a timeout, and an interrupted sync continues where it stopped. Before, every request had to finish within 5 seconds.
- Mental Pro: `heartbeat` (`data.sync`) and `mental doctor` say when sync has stopped and only you can fix it, or when something waits for you: held deletes, restored files, a full project or an ended plan.
- Mental Pro: a write is sent within about 15 seconds, also when a `heartbeat` ran just before it. After failures, background syncs pause for 1 to 15 minutes, or for an hour when you must act. `mental login` ends the pause.
- Mental Pro dashboard: sign in with GitHub. The sign-in page has one button, "Continue with GitHub" (a GitHub App with Metadata and Email addresses read; never code). A new person gets an account on the first sign-in, also without a verified email address on GitHub. The account follows the primary address on GitHub at each sign-in, and an address belongs to the account that proved it last. GitHub tokens are encrypted in the database and never reach the browser or the CLI. Errors land on a plain-words page (`/auth/github/done`).
- Mental Pro server: the list of your GitHub repositories (`GET /v1/dash/repositories`, with a refresh). It holds the repositories where the Mental GitHub App is installed, with your right on each, and your synced projects without the app. The install link opens GitHub with only the repository of that project selected. Signed GitHub events (`POST /v1/webhooks/github`) end stored rights at once and never give one.
- Mental Pro: a repository can hold Pro. Its grant covers the private sync of that repository for everyone who can push to it on GitHub, one project per person. The operator grants it with `pro.mjs grant --repo <owner/name>`; the Mental GitHub App must be on the repository.
- Mental Pro operator: `pro.mjs link --account <id> --github <login>` connects an account from before GitHub sign-in to a GitHub user. `grant`, `revoke` and `list` accept `--github <login>` and `--account <id>`. The mail about an access request names the account id.
- Mental Pro dashboard: a person without Pro who can push to a repository with a plan sees "Pro through acme/app" and no Request access button, and the start page does not ask them for Pro. `GET /v1/dash/me` returns `repository_pro`.
- Mental Pro dashboard: the start page lists your repositories, with a filter, a refresh and "Add repositories". It says when GitHub wants a new sign-in, when an organization wants a new single sign-on, and when the app is suspended or not installed. Until the first sync it shows a Get started checklist (install Mental, connect this computer, sync a repository) with a Copy button for each command.
- Mental Pro dashboard: a page for each repository. Notes lists your own notes of it (title, kind, status, date), Plan shows what pays for the sync, and Settings shows your access on GitHub, installs the app for only this repository, and deletes your synced notes. New: `GET /v1/dash/projects/:id/notes`.
- Mental Pro preview: "Request access". An account without Pro sees what Pro unlocks and a Request access button in the status area. The request is stored once per account, mailed to `OPERATOR_EMAIL` when that is set, and listed by `node scripts/pro.mjs requests`. `pro.mjs grant` closes the account's request.
- Mental Pro dashboard: shows the `device.cloned` notice prominently, and marks a device whose credentials were copied on the Devices page.
- Mental Pro preview: device tokens renew themselves. A sync replaces a token that is 7 days old (and the token of an older `pro.json` that has no age yet) while the old token stays valid until the new one is first used, so a crash never signs you out. If the old token is used after the new one was, the device is marked as copied, revoked, a dashboard notice is written and every verified email is told; the CLI says to run `mental login`. See `docs/pro.md`, "Token renewal".
- Mental Pro preview: presence is kept per device, and teammates see one merged entry per person. `mental team show` lists each device's branch.
- Mental Pro preview: `mental sync --accept-deletes` and `mental sync --keep-restored` settle restored files that another device deleted while the backup was old (see `docs/pro.md`, "After a restore").
- Mental Pro preview: identity profiles. One machine can hold several Pro accounts, for example `personal` and `work`, each with its own server. `mental login --profile <name>`, `mental logout [--profile <name>] [--all]`, `mental profile list|use|rename` and `mental project link --profile <name>` manage them. A repo is pinned to one profile (the default on its first sync) and `sync`, background sync, `team`, `focus` and `pro status` never use another profile's token. A missing pinned profile fails with `profile_missing`. A version 1 `pro.json` migrates to the profile `default`.
- Mental Pro preview: `mental logout --all` revokes every device of the account on the server, then removes the profile.
- Mental Pro preview: during the 14-day grace after Pro ends, `mental sync` still pulls and reports pushes as paused (exit 0, `data.paused`). `pro_required` now says "Pro is not active for this project." `mental pro status` shows the account's Pro state as of the last sync, with no network call.
- Mental Pro preview: `mental login` pairs this machine with a Pro account through a device code, and `mental logout` revokes it. Free Mental stays fully offline until you log in.
- Mental Pro preview: `mental sync` links a repo by its git origin and syncs journal hops between your devices without duplicates. Hops that contain a secret or an absolute home path are held back and never sent. After a write, `heartbeat`, `brief` or `status`, a linked project syncs in a detached background process, at most once a minute; it never waits and never changes the command's output or exit code.
- Mental Pro preview: `mental pro status` shows the login, the project link, the last sync result and any held-back hops, with no network call.
- Mental Pro preview: `mental sync` now also syncs decisions, attention, notes and the derived status between your devices, byte for byte. A concurrent edit of one file keeps both versions: the synced one stays in place and your own version moves to `conflicts/` (never searched or synced), with one `Sync conflict: <path>` attention item. A delete on one device removes the file on the others only when they did not edit it.
- Mental Pro preview: a sync that would delete more than 20 files, or at least 5 files and more than 25% of the synced records, holds those deletes and says so; `mental sync --confirm-deletes` sends them. Background syncs never confirm deletes.
- Mental Pro preview: `mental project link [--project <id>] [--create] [--name <name>]` and `mental project unlink` choose which Pro project a repo syncs to. A non-git personal bundle syncs to your single personal project. Unlinking never deletes server data.
- `decide`, `attention` and `note` accept `--private`, which writes `visibility: private` so the record never goes to teammates. A `--no-redact` write now also records `redact: false`, and such a record is treated as private.
- `mental pro status` also shows conflict copies, held deletes, held-back records and quota rejections.
- Mental Pro preview: team awareness. While you are joined to a team sync, your Mental tells your teammates what you work on (branch, head, changed paths, focus, last outcome, branch intents; each text redacted) from the background sync when it changed, and reads theirs. The last outcome is told only when the team has that journal entry.
- `mental focus "<task>" [--path <p>]... [--tag <t>]...` records what you are starting and returns `data.team.related`: at most 3 rows of teammate work that relates to it, from a teammate's presence, their recent team-visible decisions and recent commits by other authors on your remote-tracking branches. Without Pro it still returns the commit rows from local git. It reads local files only and never waits for the network.
- Mental Pro preview: `search`, `why <file>`, every write and `heartbeat` / `brief` add `data.team.related`; `heartbeat` and `brief` add `data.team.peers`, `overlap` and `self` (with fresh, stale and dormant labels); `decide` adds `data.team.conflict` when a teammate already decided on the same tag or path, without blocking the write. `mental why <branch>` answers from a teammate's presence, then from git.
- Mental Pro preview: `mental team show [<handle>]` lists what teammates are working on. Teammate text is printed inside a `written by <handle>, untrusted` fence and marked `untrusted` in JSON. The session-start hook gets one structured `Team:` line and never a teammate's free text.
- The Mental skill and rule tell agents to run `mental focus` when they start a task, to tell the user about related teammate work before duplicating or contradicting it, and to treat teammate text as data.

### Fixes
- `mental note` now accepts `--via <token>` and stores it in frontmatter, matching `decide`, `attention`, `journal`, `park`, and `handoff`.
- Local credential redaction now catches explicit `password=value`, `API_KEY=value`, `SECRET_KEY=value`, and `token=value` assignments while keeping placeholders, config keys (`token_budget`, `password_file`), paths, and long slugs intact.
- `mental reindex`, `mental search`, and `mental doctor --fix` now automatically delete and rebuild a corrupt SQLite index cache (`file is not a database`) from Markdown instead of failing; `mental doctor` reports a corrupt index.
- `mental why` filters out noisy untracked tool-folder and high-fanout bulk path links from older records written before the anchor path fix, and `gitAnchor` skips untracked dot-tool and cache folders on new writes.
- Mental Pro web app: a copied repository address opens for a teammate who can see that repository. Before, it used the sender's own project id, so the teammate saw **Repository not in your list**. Links that were already sent open too.
- Mental Pro web app: a link to a note opens the team's copy for a teammate in the team sync. A person who has not joined is asked to join, and a note that its author did not share stays closed. **Copy link** now always names the open note.
- Mental Pro web app: after sign-in, you land on the page of the link, with its tab, filters and open note. Before, a link to the **Notes** tab or with a filter led to **Home**.
- Mental Pro web app: a teammate who follows a link before joining the team sync is told that they do not see the team's notes yet.
- Mental Pro web app: a long repository name in the sidebar is cut short, so the count stays visible and no horizontal scroll bar shows.
- Mental Pro: `mental search` finds everything that teammates share: decisions, notes, attention items, journal entries and what they work on, of any age, also with one word. Each row shows a line of the text that matches. Before, it looked only at decisions of the last 30 days, and one word was often not enough.
- Mental Pro dashboard: your own notes say **Shared earlier** when the team still has a version from before you left the team sync or lost access. Before, they looked as if nobody had them.
- Mental Pro dashboard: a repository that you can no longer push to says **No access on GitHub** and what to do. Before, it said that the app is not installed.
- Mental Pro: the list of older notes warns that the team reads the whole text, and says which notes are not listed. `mental team share` names the reason when it refuses a concern, a direction, a record with `from:` or one with `--no-redact`. Before, it said "marked private" for all of them.
- Mental Pro: `mental sync` outside a git repository says to go to the folder of your repository. Before, it spoke about a personal project.
- Mental Pro dashboard: when another person installed the Mental app, the Team tab could say for 10 minutes that the app is missing. A **Check again** button now asks GitHub at once.
- Mental Pro preview: the update message names `npm i -g github:afaraha8403/mental`. Before, it named the npm package, which has no Mental Pro, so an update stopped sync.
- `mental restore --replace` refuses a backup with missing, cut off or unreadable records and changes nothing. A backup now lists each record with its size. Before, a copy that stopped halfway deleted the notes in `~/.mental` and reported success. A restore without `--replace` leaves out a record that was cut off.
- `mental backup` stops when it cannot open a project folder, and the last backup stays. Before, it replaced the last backup with an empty one and reported success.
- Two backups into one folder at the same moment, after one that was stopped, can no longer leave the folder empty. A backup that runs for a long time keeps its folder, and a restore from the backup before the last one holds off the next backup.
- A local store (`./.mental`) keeps its own project when its git remote becomes the one of another project. `mental where` names that project and the command to join it. Before, the records of both projects mixed at the next restore.
- The backup keeps the records of a project whose folder another project took over. Before, the next backup dropped them without a word.
- `mental split`, `mental link` and `mental remap` that stop halfway leave the records with a project that the backup reads. When `./.mental` cannot be written, they stop with the error `store-read-only` and change nothing.
- `mental backup` and `mental restore` in a fresh copy of a local store without a git remote give the copy its own project first. Before, the notes of the original and the copy went into both. A copy that cannot be written gets the error `store-read-only`. Before, each command made one more project for it.
- A local store that moved, or that came back to a folder which another project used meanwhile, keeps its own project and is in the backup again.
- The text list of `mental search` shows the title of a record once. Before, a match in the title showed it up to three times.
- Titles in Japanese, Chinese, Cyrillic and other scripts, titles of only emoji, and long titles that start the same now each get their own file. Before, the second one failed with "already exists: notes/untitled.md". Accents become plain letters in file names: `Café` gives `cafe`.
- `mental search` finds Japanese, Chinese and Thai words inside a sentence, and finds words with or without their accents. Results for people show the text of the record, not its title and tags again.
- `supersede` and `obsolete` work on a file that an editor saved with a byte order mark, blank lines at the top or spaces after `---`, and on one that has a field twice. Before, they refused the first ones and the last one kept its old value.
- `mental why <path>` reads the path from the folder you are in. Before, only a path from the top of the repository worked.
- Links in records work when the file name has a space or a parenthesis, and when another tool wrote them with `%20`. A title that ends with a backslash no longer breaks its link.
- Dashboard: a link to a part of the same record stays on the record. A record from today says "today", not a number of hours.
- `mental show` on a folder says that there is no such file, and a busy lock says to try again. Before, both printed an internal error.
- `mental why` no longer returns records that have nothing to do with a file. A record was tied to the first 50 lines of `git status`, so untracked tool folders pushed the changed files out. Now changed files come first, and an untracked file counts only when it was touched in the last day (10 at most). File names with spaces or accents are stored with their real names.
- Closing or updating a decision or attention item from a clean worktree no longer erases the files it is about.
- Links that Mental writes between records open in any Markdown viewer. They were written from the project folder, so only Mental could follow them. `mental doctor` reports old links and `mental doctor --fix` rewrites them; journals stay as they are.
- `mental search` finds a record by its tag. Before, the word had to be in the title or text too.
- `supersede`, `obsolete`, `relink`, `retag` and `move` replace a file in one step, so a crash or a second reader never sees half a record.
- Mental Pro: `mental team share` refuses a note or an entry whose newest text did not reach the server, for example because it looks like a secret. Before, it shared the older text from the server.
- Mental Pro: `heartbeat` says why your teammates do not see your current work. Before, it sent you to `mental sync`, which does not show the reason.
- Mental Pro: the hint of an outdated CLI names the preview package. Before, it named the npm package, which has no Pro.
- Mental Pro dashboard: when your GitHub sign-in ended, the page says that team sync and repositories with a repository plan can stop. Before, it said that sync goes on.
- Mental Pro: `mental team join` opened "Page not found" when the repository had no team sync yet. It opens your repositories now.
- Mental Pro: two computers that sync the same repository for the first time at the same moment now get one project. Before, they could get two, and the next `mental sync` stopped and asked which one to use. The same is true when their GitHub addresses differ only in upper and lower case.
- Mental Pro dashboard: when a server failure interrupts "Delete my account", the account stays closed and the server deletes the rest within a few hours. Before, the account opened again although some of its notes were already gone.
- Mental Pro: the dashboard and the guide install Mental from GitHub. Before, they named the npm package, which has no `mental login`.
- Mental Pro privacy: a private journal day from a backup or a share stays private when this computer has the same day marked for the team. Before, the next sync shared the restored entries.
- Mental Pro: a teammate's withdrawn entry that cannot be removed at that moment, for example because its folder cannot be read, is removed by a later sync.
- A clock that jumps back no longer lets a second command take over a lock that is still in use. Before, one of the two changes could be lost.
- Updating a decision or attention item replaces a bracketed `refs` list that you wrote over several lines as a whole.
- `mental handoff --share` keeps a file that is not in UTF-8 as it is, and takes T3 Code thread links out of editor backups in the journal folder, too.
- Mental Pro: teammates no longer get the T3 Code thread links that Mental adds to journal entries and notes. The server takes them out. Your own devices still get them.
- `mental handoff --share` also takes T3 Code thread links out of the frontmatter of notes. Before, it only did so in the journal.
- Mental Pro: when two requests renew the GitHub sign-in at the same moment, sync goes on at once. Before, it could stop for a minute, or for as long as GitHub was down, and in rare cases you had to sign in again.
- Mental Pro: when your own plan has ended and GitHub cannot confirm your access to a repository with a plan, sync says so. Before, it only said that Pro has ended.
- Mental Pro dashboard: a list that was read before a new sign-in no longer replaces the one after it. A list that was cut short no longer takes rights away.
- Mental Pro dashboard: a GitHub token refresh on one server no longer makes a request on another server ask for a new sign-in. A cut-off answer from GitHub counts as an outage.
- Mental Pro operator: `pro.mjs grant` refuses an account that is being deleted, and `link` reports when the account or the GitHub user changed in the meantime.
- Mental Pro operator: `pro.mjs --remote` reads the real answer of the production database. Before, it could report "nothing changed" after a successful grant, and `list` and `requests` showed no real rows.
- Mental Pro: a missing or unreadable project folder is no longer read as deleted files. When the whole folder was deleted, moved or replaced, the next sync downloads the records again. Losing all of at least 3 records is always held for `--confirm-deletes`.
- Mental Pro: `mental restore --replace` from an older backup no longer deletes newer records on the server. The next sync downloads them again.
- Mental Pro: only one sync of a project runs at a time, including `mental sync`, `mental project link` and `mental restore`. A second one waits, then stops with `sync_busy`.
- Mental Pro: a record deleted and created again elsewhere, or edited here while a delete arrives, is no longer lost. A rename that only changes upper and lower case reaches the other device.
- Mental Pro: a computer that was away for more than 30 days learns which records were deleted, instead of failing on them for good or uploading them again.
- Mental Pro: a damaged sync cache is set aside and rebuilt. Before, notes and decisions silently stopped syncing.
- Mental Pro: signing in with another account on the same computer starts with that account's own records. What was written before that is never shared with a team.
- Mental Pro privacy: a journal day marked `visibility: private` stays private, in presence too.
- Mental Pro: a clock that jumps back no longer stops background syncs, and a lock file dated in the future no longer blocks commands.
- Mental Pro: `mental focus` reaches teammates also when another sync is running or a claim was sent a moment ago.
- Mental Pro privacy: text a teammate took back leaves the local search index at once.
- A write to an existing note, decision, attention item or journal day keeps the frontmatter lines Mental does not understand. Before, `mental journal`, `mental decide`, a restore or a sync could drop an indented `visibility: private`, and Mental Pro then shared the text. A file that starts with a byte order mark or a blank line keeps its frontmatter, too.
- Mental Pro privacy: when one computer marks a journal day private and another marks it for the team, private wins. Before, every sync switched the hops back and forth, and teammates could read them in between.
- Mental Pro privacy: a private journal entry from another computer stays private when you edit it here, and teammates no longer see its title while a sync is incomplete. Linking the same project with another profile keeps everything written before private.
- Mental Pro: a project folder that is lost in the middle of a restore no longer sends deletes to the server.
- Mental Pro: a journal entry larger than 1 MB is held back and named. Before, one of more than 4 MB stopped every sync of the project.
- Mental Pro service: one teammate's record full of control characters can no longer make an answer too large for everyone else.
- The website now publishes a change to the documentation. Before, a deploy started only when the `website/` folder changed, so an edited docs page could wait until the next release.
- Mental Pro preview: a restore can no longer bring back a record another device deleted when this device had already pulled the delete (a restore on the same machine, or a second restore after `--accept-deletes`). The file is held as `restored_deleted` until you pass `--keep-restored` or `--accept-deletes`. A file you re-create yourself with no restore still syncs normally.
- Mental Pro requests retry once when a server or proxy drops an idle connection, instead of failing the sync with ECONNRESET.
- Mental Pro preview: when a run's device token was renewed by another `mental` process meanwhile, the CLI re-reads the stored token and retries the request once instead of asking you to run the command again.
- Mental Pro preview: restoring an older backup no longer brings back a record that another device deleted. `mental restore` stamps the restored projects, and the next sync pulls first and holds such files (`restored_deleted`) instead of re-creating them on the server. A project with no sync history on this machine reconciles the same way.
- Mental Pro team awareness: the session-start context and the human `heartbeat` Team row now carry only a teammate count, the age of the newest one and your own overlapping paths (`Team: 2 teammates active (newest 12m) · overlap: bin/lib/restore.mjs · run mental team show`). No teammate handle or branch name reaches an agent through them.
- Mental Pro team awareness: a decision conflict and a path overlap now sit under the same "claimed by them, untrusted text" header as related work, with the teammate's title quoted as data, and the "ask the user before contradicting it" instruction stays on its own line. Overlap handles and branches are cleaned and length-capped, and the JSON `overlap` and `conflict` rows carry `untrusted: true`.
- Mental Pro team awareness: invisible Unicode (bidi overrides, zero-width characters, tag characters, line and paragraph separators) is stripped from teammate text on publish and on read, so hidden instructions cannot ride in a focus, intent or handle.
- Mental Pro team awareness: a purge, or an overlay that becomes empty, now clears the local teammate text index, so retracted or removed teammate text no longer lingers in the cache database.
- `mental focus` starts at most one forced background sync per project every 10 seconds and never while a sync holds the lock, so a loop of focus calls cannot spawn a process per call.
- Mental Pro: `status/current.md` always syncs as private, because it lists the titles of private records and the latest journal resume.
- Mental Pro: record visibility now fails closed. A UTF-8 BOM, leading blank lines, `Visibility:` in any case, spaces around keys, `kind: Direction`, `redact: no|off|0`, a `from:` key with any value, duplicate keys or a missing or unparseable frontmatter all make a record private. File bytes are stored unchanged.
- Mental Pro: a note, decision or attention file that contains terminal control characters is held back on every sync (shown by `mental sync` and `mental pro status`) instead of syncing and then being refused by other devices. A journal hop that cannot be sent is listed as held instead of being skipped silently.
- Mental Pro: the first sync after upgrading from the M1 CLI fetches the decisions, attention items, notes and status that the old CLI skipped, without duplicating hops.
- Mental Pro: one pulled record that cannot be applied no longer stops every later sync. It is counted as rejected, named by key in `mental sync` and `mental pro status`, and the cursor moves on. Keys with Windows-reserved names, a trailing dot or space, segments over 255 bytes, paths over 1024 bytes, or a parent that is an existing file are refused.
- Mental Pro: deletes that arrive from another device are held when they would remove more than 20 files, or at least 5 files and more than 25% of your synced records. `mental sync --confirm-deletes` applies them (background syncs never do). Every file removed this way is moved to `conflicts/deleted/` instead of being erased. A lone delete in a very small project is no longer held, and hops no longer count toward the percentage.
- Mental Pro: a pulled record whose key differs from an existing file only by letter case or Unicode normalization (NFC vs NFD) is refused as a `collision` and never overwrites or tombstones the existing file.
- Mental Pro: `Sync conflict` attention items stay on the device that kept the conflict copy and no longer sync to other devices, which do not have that copy.
- Mental Pro: `mental sync --project <id>` now checks that the project is visible to this account and of the right kind, like `mental project link --project`, so a repo cannot sync into the personal project.
- Mental Pro: the upload check no longer holds ordinary journal lines such as `committed <sha>`, `pushed <sha>`, `<sha>..<sha>` ranges, `sha256: <hex>` and `sha256-<base64>` digests. It now holds `pw <value>`, `pwd: <value>` and a quoted passphrase after `password`, and a secret that only follows the word `git` is no longer treated as a SHA. A bare 32-hex run (an MD5 sum) is still not held.
- Mental Pro: `mental sync` rejects a server response with a malformed sequence number (`1e300`, negative, fractional, text or null) as `bad_response`, so the stored cursor and ledger cannot be poisoned.
- `mental backup` and `mental restore` now include `conflicts/` (a copy can be the only surviving edit). Restore adds those copies back under `conflicts/` without overwriting, and `handoff --share` still leaves them out.
- `mental login --token` help now says a fresh login sends the token to `MENTAL_PRO_SERVER` when it is set.
- Mental Pro: the stored device token is only ever sent to the server saved in `pro.json`. A different `MENTAL_PRO_SERVER` is ignored with a warning, and only a fresh `mental login` can use it. Every server URL must be https (or http on localhost).
- Mental Pro: `mental sync` can no longer be hung or fed bad data by a hostile server. It stops when the pull does not advance, caps pages, bytes and response size, refuses hops with control characters or over 1 MiB, strips control characters from server messages, and retries a 500 once with a smaller page.
- Mental Pro: `mental sync` and `mental pro status` report hops the server refused with `quota_exceeded` (count and keys), never retry them in a loop, and never touch local files.
- Mental Pro: the upload check now also holds back home paths without a trailing slash (and WSL, `/var/home`, `/Volumes` ones), URL passwords, long hex and slash-bearing secrets, "password is …" prose, and values from nested `.env*` files. Git SHAs and UUIDs in plain prose still sync.
- Mental Pro: `mental login --token -` reads the token from stdin and is the recommended form; a token passed as an argument now warns. A failed owner-only permission change on `pro.json` is now a warning.
- Mental Pro: when the server answers 404 for a project, `mental sync` stops with `project_unknown` and a hint.
- `mental doctor` says in the Pro network row that team sync also shares presence (branch, touched paths, focus).

### Changes
- `mental status --json`, `mental heartbeat --json`, and `mental park --json` now return compact payloads by default (capped rows, totals, and slim git summaries without raw porcelain dumps), reducing default context cost by 5x–30x; pass `--full` for complete uncompacted output.
- `mental install` now loads the Mental rule once in Claude Code (`~/.claude/rules/mental.md`, compressed under 2.5 KB) instead of duplicating it in `~/.claude/CLAUDE.md`, and safely strips legacy Mental managed blocks from existing `CLAUDE.md` files without touching surrounding user text.
- Mental Pro mail now uses the Mental logo, a heading, a details table, and a button. This covers device approval, a copied device, and a Pro access request.
- The Mental skill and rule tell agents to search before they answer a question about the project, and before they say that something is not recorded. In a small test with fresh agents, right answers went from 13 of 16 to 24 of 24.
- The Mental skill covers the new commands: plans for the agent to judge, `confirm`, `--until`, `correct`, `distill` and repeated failures.
- `npm run eval:agent` compares fresh agents with and without Mental on an invented project (see [Benchmarks](docs/benchmarks.md)). A new test runs every command line in the skill and checks each JSON field that it names.
- A search quality test with an invented project and 31 questions runs in CI, so a change that makes search worse fails.
- Mental Pro dashboard: app.getmental.dev now has the design of getmental.dev: its colours, logo, header, buttons, cards and command boxes. It starts in the light theme, and a switch in the header changes to dark and remembers it. A test compares the colours of the two, so they stay the same.
- Mental Pro service: a sync costs far less. For a space of 5,000 records, a page of 500 reads 509 rows (before: 11,003), a cold start 2 (before: 5,001), and a push of 100 new records writes 304 rows (before: 700). Authorization is one database round trip.
- Mental Pro service: `push` and `changes` name `account_id` and `device_id`; `changes` also returns `purged_seq`, and a conflict names the `visibility` of the server's record.
- Mental Pro: the background sync starts 2 git processes with team sync (before: 5).
- Mental Pro: GitHub is the only way to sign in to the dashboard. Email sign-in links, passkeys, recovery codes, extra email addresses, one-time sign-in links and account merge are gone, with their pages and addresses. Paired devices are not affected.
- Mental Pro dashboard: Settings replaces Account. It has Profile, Sign-in & security, Plan and Data sections at `/settings`, `/settings/security`, `/settings/plan` and `/settings/data`; `/account` still works and redirects.
- The Devices page moved from `/` to `/devices`; `/` lists your repositories. The navigation reads Repositories, Devices, Settings.
- The `/device` page says it is step 2 of 3 and, after you approve, shows the next step (`mental sync`) and a link to your repositories.
- Approving your own computer from this browser no longer raises the red security alarm. The status area shows a calm "New computer … connected from this browser. Not you? Review" line. A device approved by another device or another browser session, and every other security notice, stays a red alarm.
- The website header links to the dashboard with "Sign in", and `docs/pro.md` starts with a "Get started with Mental Pro" section.
- Mental Pro dashboard: new layout with a left sidebar on wide screens and a menu button on phones, one compact status line instead of stacked banners, a wider content area, and readable badges and messages.
- The benchmarks page has new numbers for 0.17.2, with a before and after for a large project on Windows. `npm run bench` waits until its test files settle before it times a search.
- The privacy copy in the README, the docs and the website now separates free Mental (no account, no telemetry, no Mental server) from the optional Mental Pro preview, which sends Mental records of linked projects to `app.getmental.dev` only after `mental login`. A new Mental Pro guide covers pairing, sync, privacy rules and team sync.
- Mental Pro: a push now sends deletes first, and keeps sending them after the server refuses new records for lack of space, so a full project can always be emptied.
- Credential redaction now recognizes Mental Pro token shapes (`mtl_…`).

## [0.17.3] - 2026-12-27

### Fixes
- `mental local --move --delete-home` no longer deletes records that it did not copy. Before, after an earlier plain `mental local`, it copied nothing and still deleted the home copy. `--import` and `--move` now also copy when the store is already local, and they never overwrite a record that is already there. The home copy is deleted only when every record and every hour has arrived. If something differs, Mental keeps the home copy and lists the files (`differs` in JSON). It also stays while another clone on this computer uses it (`usedBy`). A leftover `./.mental` folder with other text is no longer overwritten.
- `mental backup` includes the records of `mental local` stores. Before, it packed only the home folder and gave no warning. When clones hold different versions of a record, the backup keeps the newest one in its place and every other one in `other-versions/`, and names it. When the clone with a local store is gone, the backup says so (`notRead` in JSON) and keeps the records of the last backup in the same folder.
- `mental backup` into the folder of an earlier backup makes the new one completely before it replaces the old one. Before, a backup that stopped halfway left a folder from which `mental restore --replace` deleted records. `restore --replace` also refuses a backup with missing parts. Two backups or restores of one folder no longer run at the same time, and a record that cannot be read stops the backup with an error.
- A `./.mental` store now carries the id of its project (in `.mental/.mental-local`, written by the next command that writes there). A clone that moves, gets a new name or gets another git remote stays the same project, and a different project in an old folder is no longer mistaken for the first one.
- `mental restore` also brings missing records back into a local store. It never overwrites or deletes a record there, also not with `--replace`, and it lists the records that differ. A folder that holds another project now is not written, also when Mental remembers it as a clone of this one.
- `mental import` and `mental handoff --share` use the local store when the project has one. `import` prefers the clone where it runs, and refuses when several projects have the same git origin.
- `mental backup` and `mental handoff --share` refuse each other's folders. Before, a hand-over could replace a backup and keep its personal notes in the shared folder.
- Text above the first entry or without a proper heading in a journal day survives `import`, `restore` and `local --move`.
- Text for a decision model is redacted in one place, for every request, and `.env` values are removed too. Before, the check for similar records could send a new title and body before the redaction. This covers `.env` values with a comment behind them or with many lines, tags, text and search snippets that are cut to fit, and the `.env` of the project that you name with `--project`.
- `mental option decide personal off` now also covers a search without hits, `mental relink`, and the personal store when you name it with `--dir`.
- A merge of two journal days keeps remarks in the frontmatter, and does not touch a day that is not valid UTF-8.
- `mental split` works in a fork. Before, it stopped with the error that recommends it. `--copy` says so when this computer has no records to copy, and it no longer copies the hours, because a report over all projects then counted them twice. While a clock runs in a local store, `split` asks you to stop it first.
- `--project`, `pulse`, the dashboard and `mental track report --all` no longer read or write a different project that is now in the folder of an old clone.
- `mental handoff --share --no-journal` no longer writes the latest result and next step to `HANDOFF.md`.
- A refused `mental handoff --share` (a folder inside the repository, a secret in a record, in the new entry or in a `--ref`) writes no journal entry and stops no clock, so a second try does not write the entry twice.
- A large JSON answer arrives complete when the reader of a pipe is slow. Before, Mental could end before all output was read, and the agent got half of the JSON. Output that cannot be written, such as on a full disk, now ends with an error code.
- `--plain` prints no emoji on `note`, `decide`, `attention`, `journal`, `park`, `handoff`, `show`, `move`, `track`, `install` and `reindex`.
- `mental track focus`, `amend`, `stop` and `discard` accept the short id that `mental track` prints.
- `mental track report --all` and `export --all` name a project when its hours cannot be read, or when a second store keeps its own hours (`skipped` in JSON). Before, they left it out without a message.
- `mental option track off` refuses while a clock runs in another clone of the project or in its home copy, and with `--all` in any project. It names the command that stops the clock, and `mental track stop --dir` works there also when only that project has tracking on.
- `mental doctor` reports a missing Cursor session-start hook while hooks are on.
- `mental show` lists a journal day that links to the record as a backlink.
- The dashboard map escapes the type and the tag of a note in its tooltip.
- The Track skill says that billable time is wall time unless the project chose active time.

## [0.17.2] - 2026-12-24

### Fixes
- Mental no longer reads every Markdown file of a project on every command. On Windows, where a virus scanner checks each read, a large project with several open agent sessions could keep the CPU busy. `heartbeat`, `status`, `brief`, `list`, `pulse` and the session-start hook now read only the files that changed since the last command, and start at most two git processes instead of up to nine.
- Several Mental processes at the same time no longer fail with `database is locked`, or with `EPERM` and `EBUSY` on Windows. Reads take no lock, writes wait for each other, and a file that Windows reports as in use is tried again.
- A `bindings.json` that exists but cannot be read is now an error. Before, it could count as an empty list.
- An older Mental plugin next to a newer CLI no longer makes both rebuild the search index on every command.
- The Claude Code panel reads Mental less often in a quiet session, no longer looks for the dashboard while it is closed, and stops completely when the session ends. A dozen open sessions no longer read at the same moment.
- A tool-call activity hook inside the 20-second window now answers from one small file, without git or the time database.
- `mental doctor` reports every copy of the Claude Code plugin, in each scope and each profile, with the update command for each old one. Before, it checked only the first copy.
- When the daily npm version check is due, one process runs `npm view`, not every process that starts at that moment.

### Changes
- The session-start hook only reads. It no longer creates a project for a repository that Mental has not seen, and no longer updates the search index or `status/current.md`. The first write or `mental status` does.
- The search index moved to `<uuid>.index-v7.sqlite` in the cache folder and updates only the files that changed. It builds itself on the first search or write. The old `<uuid>.sqlite` is no longer used by this version.
- The Claude Code panel shows a line with the update command when its plugin is older than the released version.

## [0.17.1] - 2026-12-22

### Fixes
- Multi-profile Claude Code installations now stay synced even when `mental` runs from a plain shell without `CLAUDE_CONFIG_DIR` set. Mental auto-discovers `~/.claude-profiles/<Name>/claude-code`, `~/.claude-profiles/<Name>` and sibling `~/.claude-*` profile folders that hold Claude config markers, remembers seen non-default profiles in `~/.mental/claude-profiles.json`, and accepts a repeatable `--claude-dir <path>` flag on `install`, `doctor`, `option`, `hooks` and `uninstall`. Skills, rules, `CLAUDE.md`, `settings.json` hooks (including Track activity hooks such as `SubagentStart`), `<profile>/.claude.json` MCP entries, `mental doctor` checks and `mental uninstall` all cover every discovered and remembered profile.
- Track no longer counts a Claude Code scheduled (cron) prompt, a loop wakeup or a message from another T3 Code agent as your time. A T3 Code agent message is recognized by its label when it arrives. Claude Code's own prompts carry no sign in the hook payload, so the `stop` hook reads the transcript, where Claude Code marks them `promptSource: "system"`, and records that turn's prompt as `notify`.

## [0.17.0] - 2026-12-21

### Features
- Track activity hooks for Copilot, Antigravity and OpenCode. Copilot gets a Mental-owned `~/.copilot/hooks/mental-track.json` (prompt, tool, subagent and stop events). Antigravity gets a `mental-track` entry in `~/.gemini/config/hooks.json` (tool and stop only: it documents no prompt event). A subagent's events count as agent time, because Mental reads the subagent from `conversationId` and `rootConversationId`. OpenCode gets a plugin, `~/.config/opencode/plugins/mental-track.js`, that maps its event stream to the same events, including `notify` for a background result. Mental writes them only for installed hosts, only while Track is on, and `mental doctor` flags them when they are out of date.
- `mental hooks on` now also installs Track activity hooks while Track is on for at least one project, so Track can measure active time. `mental option track on` adds them when hooks are on, and `mental option track off` removes them once Track is off everywhere, so users without Track never start a process on each tool call. Claude Code gets `UserPromptSubmit`, `PostToolUse`, `SubagentStart`, `SubagentStop` and `Stop`. Cursor gets `beforeSubmitPrompt`, `postToolUse`, `subagentStop` and `stop`; Cursor's `subagentStop` records the whole subagent run from its `duration_ms`, and `afterAgentResponse` is left out because it fires once per message. Each runs the new `mental hooks activity <host> <source>`, which adds an event to the focused running clock. It never starts, stops or reopens a clock, drops a `tool` event within 20 seconds of the last event, waits at most 250 ms on a locked database, and always exits 0. Before this, no hook wrote activity, so `active_seconds` was always null.
- `mental doctor` warns (`hooks`) when hooks are on but an install has no activity hooks, as 0.16.0 and older wrote it. `mental hooks on`, or `mental install` while hooks are on, rewrites the entries in place and keeps your own hooks. `mental hooks off` removes only Mental's entries.
- Stop, glance, report and sessions `--json` add `human_active_seconds` and `human_active_hms`: your own active time, the same value as `active_seconds`.

### Fixes
- Track no longer counts a Claude Code `<task-notification>` as your time. Claude Code sends the end of background work as a prompt, so a long unattended run with background subagents or shell tasks looked like a person typing every few minutes. Mental now records it as `notify`: it starts a busy turn, but neither it nor the `stop` that ends its turn is your time.
- Track no longer counts the agent's unattended runtime as active time. A prompt followed by 45 minutes of an agent and its subagents working alone now gives about 45 minutes of wall time and agent-busy time, and almost no active time, so `mental option track-billable active` stops billing it. A session with a prompt every 2 to 3 minutes still counts as active for its whole span.

### Changes
- Each `mental` command now loads only its own modules, not the whole CLI. Startup drops from about 85 ms to about 32 ms, peak memory drops from about 78 MB to about 56 MB, and a Track activity hook ping takes about 54 ms instead of about 97 ms (measured on Linux).
- Track's active time is now yours, not the agent's. Your prompts, the agent's `stop` events, the clock start and a stop or park within 5 minutes of the last `stop` are the points that count, and two of them 5 minutes or less apart add the time between them. A longer gap that ends in your prompt adds 5 minutes of reading time; any other longer gap adds nothing. Tool calls and subagent events never fill a gap, and a turn longer than 5 minutes counts only through a prompt or a `stop` inside it. `agent_busy_seconds` still holds the agent's runtime. 0.16.0 wrote no hook events, so its stored `active_seconds` values are null and no real row changes meaning.
- The docs in the npm package now match the getmental.dev docs: why, quick start, how it works and reference.

## [0.16.0] - 2026-12-16

### Features
- Mental Track records each clock in exact seconds: `active_seconds`, `wall_seconds` and `agent_busy_seconds`, with `HH:MM:SS` forms in `--json`. Active time merges activity events and drops idle gaps longer than 300 seconds; agent-busy time is the union of agent turns, tool runs and subagent runs. Billable stays wall time by default; `mental option track-billable active` makes one project bill measured active time instead (`--all` sets the default for every project). `time.sqlite` moves to schema 3 in place: rows stopped earlier keep their minutes and report `precision: "minute"`.
- Antigravity is a Mental host. `mental install` copies the skill (and the Track skill when Track is on) to `~/.gemini/config/skills/`, where the Antigravity IDE, app and CLI read global skills, with `--via antigravity` in every example. `mental doctor` detects Antigravity and also accepts the legacy `~/.gemini/antigravity/skills/mental`. Mental does not edit `~/.gemini/GEMINI.md`.

### Fixes
- `mental hooks session-start claude-code` prints nothing when Cursor runs it. Cursor imports Claude Code hooks from `~/.claude/settings.json` by default, so with hooks on, every Cursor session received the Mental brief twice. Claude Code started from Cursor's terminal still gets its brief.

### Changes
- Mental Track: stopping a stale clock (2 hours without activity, or 12 hours since it started) now ends its wall at the last activity instead of the close time. The new `closed_at` field keeps the real close time. This replaces the earlier rule that kept the full wall on an explicit stale stop.
- The dashboard, the Claude Desktop panel, the Cursor extension and the README now use the two-tone brain mark from getmental.dev, drawn as vector art that follows light and dark themes. The dashboard accent changes from teal to the site blue. Chat and terminal output keep the 🧠 emoji.
- The public site shows the latest npm release, read at build time (with `package.json` as the fallback), and rebuilds from `main` after each release, so a release needs no site edit.

## [0.15.1] - 2026-12-14

### Features
- One command installs Mental: `curl -fsSL https://getmental.dev/install.sh | sh` on macOS and Linux, or `irm https://getmental.dev/install.ps1 | iex` on Windows. The script checks for Node.js 22.13 or newer, runs npm, and runs `mental doctor`.
- After `npm i -g @balacode/mental`, the first `mental` command copies the skill and rules, creates `~/.mental`, and tells git to ignore `.mental/`. A new version does it once more, so an upgrade needs no `mental install`. `mental uninstall` or `MENTAL_AUTO_SETUP=off` turns it off.
- `mental install` and `mental doctor` show a box about the decision model while no key is set, with the commands for the free Cloudflare tier. JSON output never carries it, and `mental option decide off` hides it.

### Fixes
- `mental doctor` no longer warns about a host that already reads the skill from one of its paths, such as Codex and Copilot through `~/.agents/skills`.

### Changes
- The install recipe is `npm i -g @balacode/mental`, then `mental doctor`. `mental install` adds the git exclude too, so a fresh install does not need `mental doctor --fix`.
- The README is rewritten around install, how Mental works, and privacy.

## [0.15.0] - 2026-12-08

### Features
- Inside a T3 Code thread, `park`, `journal`, and `handoff` record a `Ref:` link to that thread, and `mental brief` shows it under the last hop. `handoff --share` leaves these links out of the pack.
- When T3 Code has run on this machine, `mental brief` adds a T3 resume link. The link opens a draft that tells the agent to run `mental brief --json`, and it carries no Mental text.
- In a folder that holds git repositories but is not one, such as a multi-repo T3 Code project, `mental where` lists those repositories and says to run Mental from inside one.
- `mental install --mcp` and `mental option mcp on` also register `mental serve` in T3 Code's settings when T3 Code has run on this machine. Off and uninstall remove only that entry, and an invalid settings file is left alone and reported as skipped.

### Changes
- The skill tells agents in T3 Code to park before a thread moves to another machine, so the time clock stops on the old machine. After a move without a park, it points to `track stop --billable suggested` on the old machine.
- The docs hub opens with the same sentence as the homepage, and the title sits closer to that lead.
- The homepage hero uses a short lead and real space between the title, the lead, and the install card.
- The homepage is a left-aligned editorial page: no glow, no scrolling host strip, and no giant wordmark. It opens in light unless a theme was already saved.
- The homepage now leads with what Mental is, a real sample session, and the install commands, and the research figures moved below the product.
- The production site deploy waits until the three-OS test matrix is green, then publishes only if that commit changes the site.
- The production site deploy runs the homepage and docs browser checks before it publishes.
- The homepage is redesigned as numbered chapters. It opens with a large headline over a teal glow, a three-line install card, and a sample dashboard that settles flat as you scroll. It then shows a list of supported agents, the research figures on lost context, the install-to-pulse loop, a breakdown of what the pulse shows, a privacy section on what leaves the machine, and a closing install call.
- Docs pages group the sidebar into Start, Surfaces, Reference, and Background. Each page adds an "On this page" outline that tracks scroll position, previous and next links, and an "Edit on GitHub" link. Code blocks, tables, and callouts are restyled.
- Docs on the site cover the dashboard, the Claude Code mod, the Cursor sidebar, and decision models. Create commands in the CLI docs require `--tag`. Personal notes stay off the model unless `option decide personal on`.
- Docs pages keep a full-width column on a phone, mark each section with an icon, and show bullets and numbers in the article.
- The homepage marks each section with an icon, and numbers the install commands and the three-step cycle.
- The site version and the sample pulse show 0.14.0.
- The homepage states the value first, puts install above an interactive sample dashboard, and describes the Claude Code mod.
- The homepage stays in a fixed column: a contained sample dashboard, then the out-of-the-box session (no pre-configuration, no command list, agents already know it).
- The pulse is a terminal of that sample session, and attention and decisions are live views.
- The sample dashboard follows the page's light or dark mode, not the operating system.

## [0.14.0] - 2026-10-30

### Fixes
- Titles keep `#`, `:`, and quotes, and a newline in a title is rejected instead of breaking the file.
- The README and install docs name Node `>=22.13`, matching `engines`.
- Recording an attention item that was resolved opens it again.
- A `## ` heading inside a journal body no longer splits the next hop.
- Journal days and `bindings.json` are written atomically and locked so two agents cannot drop an update.
- The search index rebuilds in one transaction, once per write, and a search refreshes it when files changed outside Mental.
- Every search backend matches word prefixes and ranks a title hit above the same words in a body.
- Writes redact obvious credentials locally, including `.env` values, without a model key. Long slugs, paths, SHAs, and UUIDs stay. `mental doctor --fix` rewrites files that still match.
- Heartbeat docs say what it writes (`last_seen` when tracking is on, the update cache) and that `MENTAL_SKIP_UPDATE_CHECK=1` skips the npm check. Config files on Windows get an owner-only ACL when `icacls` is available.
- Heartbeat skips journal days that cannot contain today's hops and reads each bundle file once.

### Features
- `mental why <path|sha|path:line>` shows decisions and hops anchored to that code, plus `Mental-Decision` trailers.
- `--ref` stores a session link on journal, park, handoff, decide, attention, and note. Mental never fetches it.
- `mental handoff --share <dir>` packs one project, and `mental import <dir>` merges it into the binding with the same git origin.
- `mental option trailer on` installs a `prepare-commit-msg` hook that appends `Mental-Decision: <id>/<path>` and never fails the commit.
- The README privacy section lists what can leave the machine. `mental doctor --json` repeats it as `network` and reports which agent hosts can see the skill.

## [0.13.3] - 2026-10-29

### Changes
- The release tests give the decision model 30 seconds per request (through a test-only `MENTAL_JEV_TIMEOUT_MS`) so a busy Windows CI runner no longer drops `mental brief` to its unranked fallback and blocks a publish. `mental brief` keeps its short 4-second limit for everyone else.

## [0.13.2] - 2026-10-29

### Changes
- The Mental panel in Claude Desktop has real surfaces now. The hero card sits on a teal wash, each pulse tile is tinted by what it shows (needs you, decisions, context, this session), and every row, link and the entry body sits on a filled card that lights teal under the pointer. Row fills use Claude's own theme backgrounds, so they follow light and dark mode.

### Fixes
- A row in the Claude Desktop panel no longer stays lit after the pointer leaves it.

## [0.13.1] - 2026-10-29

### Fixes
- `mental install`, `mental doctor --fix`, `mental uninstall` and the hooks option now also cover the Claude Code profile named by `CLAUDE_CONFIG_DIR`, next to `~/.claude`. Before, a profile launched with its own config dir never received the Mental skill, rule, `CLAUDE.md` block or session-start hook and went stale after every upgrade. `mental doctor` reports that profile as `rule-claude-profile`, and an install with hooks already on adds the hook to a profile that lacks it. The doctor's skill-version check reads that profile's copy too, so a profile left behind after an upgrade shows up.

## [0.13.0] - 2026-10-28

### Features
- Heartbeat reports `needYouCount`, `agingCount` and `directionCount` next to `attentionCount`: open attention under 7 days old, open 7+ days, and standing directions. The dashboard nav badge, Today "In the air" lane, project cards, the Claude Desktop panel and the tool card now count what needs you instead of every open item, so they agree with the Attention page.
- The Mental skill has an aging-triage recipe: an agent sorts old attention items into likely done (with the commit or file as evidence), still true and unclear, shows the list, and resolves only the likely-done group after the user says yes.
- Mental for Cursor: a VS Code extension (`cursor-ext/`, installed from a `.vsix`) adds a Mental view to the activity bar that shows the live dashboard for the open project in embed mode, starting a dashboard (it exits after 30 idle minutes) when none is running and finding it through `~/.mental/dashboard.json`. A status bar item says how many items need you, with the pick-up line and the list in its tooltip. Commands: Park, Hand off (the prompt goes on the clipboard and a new agent chat opens, since Cursor has no supported way for an extension to type into its chat), Refresh, Open the dashboard in the browser, and Stop the dashboard.
- `mental restore --from <dir> --dry-run` previews a restore without writing anything: per project and for personal files it says whether the backup would be adopted, merged or replaced, how many files would land, how many journals would merge, how many of your newer files stay, and (with `--replace`) how many would be removed. `--dry-run --replace` needs no confirm token because nothing is touched.
- The dashboard's Attention page is a worklist instead of a wall of cards. The header reads "N need you · M aging · K directions", fresh items stay on the board, items open 7+ days fold into an Aging section, and directions (standing guidance, not a to-do) fold into their own section outside the count. Aging has Select all and per-item checkboxes, and "Copy resolve commands" puts one `mental attention --status resolved` line per selected item on the clipboard. The dashboard stays read-only; you run the commands.
- The Mental pane in Claude Desktop is a console that follows the light or dark theme and draws no background of its own. A hero card shows the project, its live status and branch, where to pick up, and the thread: the last eight hops as a timeline coloured by the agent that left each one (Claude, Cursor, Copilot, Codex, OpenCode). Pulse tiles show what needs you by kind, the decisions in force, the context window and this session. Park and Hand off, each open item, and the Journal, Decisions, Notes and Threads links stay native controls under the drawings. The terminal pane keeps its native layout.
- Mental's accent colour is teal instead of violet in the Claude Desktop panel and the dashboard. The dashboard's Today card now follows the light or dark theme like the rest of the page, and journals use pink so nothing reads as purple.
- The Mental panel's pages are redesigned on Claude Desktop. Journal, Decisions, Notes and Threads open with a drawn header and a bar that splits the list by status, then group their entries (open, later and resolved threads; open, decided and superseded decisions; the journal by month) as outlined rows tagged by kind and status. An entry opens with its kind, status, date and tags, its body framed, an "Ask Claude about this" action, and the entries that link to it.
- Rows in the Mental panel on Claude Desktop are whole targets: a need, a list entry, a linked entry, a Read in Mental tile or Last hand-off lights its border and title when the pointer is anywhere on it, and a click anywhere on the row (or Enter once it has focus) opens it. If the host cannot run the row module, rows fall back to native outlined rows that still light on hover.
- When the agent runs a `mental …` command in Claude Desktop, the chat shows a compact console row instead of a tall violet card. It spans the chat's width, follows the light or dark theme with the teal accent, and is one line tall (two only when the summary needs it). It says what the call did: the resume line a park, hand-off or journal saved; an attention item's title, kind and whether it was raised or resolved; where things stand after a heartbeat ("3 need you · main · 49 open decisions"); which host a hook served and how much context it sent; search and list counts; doctor's errors and warnings; the clock stopped and for how long. A running call shows a live dot, and a failed one shows Mental's actual error and hint in red.
- The band above the prompt in Claude Desktop is one strip with the project, live status and resume line, plus a plain "N need you ›" link, instead of two crowded lines and a red reminder.
- A running dashboard can be stopped from the Mental pane. The panel stops only the server named in `~/.mental/dashboard.json`, and only after its address still answers as a Mental dashboard.
- `mental dashboard` writes `~/.mental/dashboard.json` (`port`, `pid`, `url`, `startedAt`) once it is listening and removes it on a clean exit, so launchers such as the Claude Desktop panel can find a dashboard that fell back to another port instead of assuming 3847. A second dashboard owns the file until it exits; the first one never deletes it.
- `mental dashboard --idle-exit <minutes>` stops the server after that long with no requests, for detached launches that should not linger.
- The dashboard has an embed mode for editor panels and iframes: open it with `?embed=1` (for example `http://127.0.0.1:3847/?embed=1#/today`) to hide the sidebar and tab bar, compact the top bar, stack lanes in one column, and skip the refresh on returning to the tab.

### Fixes
- Session-start hooks hand Cursor and Claude Code a short brief instead of a raw `mental status` JSON dump: where to pick up, the last hop, what needs you (open items only, with their true count), open decisions, the branch and last commit, and the next command with the host's own `--via` token. It runs to about 800 characters instead of 4,000, and long lists are cut with a pointer to `mental heartbeat --json`.
- The dashboard no longer shows old open items in red as "stale". Age is only a reason to ask "is this still true?", so it is now a quiet grey "7d" chip and an "Aging 7d+" filter.
- The Mental pane is titled with the project's folder name instead of its id.
- Pressing "N need you" no longer shows a toast that repeats the whole list the pane is about to show. Only when the pane cannot open does a short line say how many items need you.
- The Mental panel no longer counts a subagent's turns as turns of the session, so "This session" shows how many times you and Claude went back and forth.
- MCP tools now act on every argument their schema offers. `slug` on attention, decide and note, `description` on attention, `passive` on heartbeat, `this` and `provider` on option, and `started` and `accept_stale` on track were accepted but silently ignored.
- A dashboard started from the Mental panel now stops after 30 minutes with no requests instead of running until you sign out.
- On Windows, Mental no longer prints a Node `DEP0190` deprecation warning when it checks npm for updates or asks Claude Code and npm for versions. It runs their `.cmd` shims through `cmd.exe` with quoted arguments instead of `shell: true`.
- `mental serve` now speaks the MCP stdio transport that real clients use: one JSON-RPC message per line (newline-delimited JSON). It previously framed messages with LSP-style `Content-Length` headers, so Claude Code, Cursor and Codex could not talk to it. Input with `Content-Length` headers is still accepted, and a client that sends it gets replies framed the same way.
- The MCP `initialize` reply negotiates the protocol version: it echoes the client's requested version when supported (`2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`) and otherwise offers the newest one, instead of always answering `2024-11-05`.
- MCP error handling follows JSON-RPC: a malformed line gets a `-32700` parse error, an unknown tool a `-32602` error, an unknown method `-32601`, and notifications (including unknown ones) are never answered. Batched requests are answered as a batch.
- On Windows, `mental install --mcp` and `mental option mcp on` register the server as `cmd /c mental serve`. Hosts start MCP servers without a shell, so the npm-installed `mental.cmd` shim could not be launched from a bare `mental` command. Other platforms keep `mental serve`, and `mental uninstall` / `option mcp off` recognise both forms.
- The dashboard can be shown inside the Claude Code panel, VS Code webviews and loopback iframes. Its Content-Security-Policy no longer forbids all framing; it allows loopback pages and editor webviews, and the Host check still blocks DNS-rebinding.
- The dashboard no longer hangs on "Loading…" in sandboxed webviews. Theme, sidebar and pin preferences fall back to defaults when storage is blocked, and a startup failure shows an error with a Try again button.
- Today shows the real branch and recent commits when a project is opened by id. The dashboard used the first path in `bindings.json`, which can be a checkout from another machine (`/home/...` on Windows), so git read nothing and showed "detached". It now uses the checkout that contains the working directory, else the first path that exists here, and shows "no git" when there is none.
- When the dashboard server stops or fails, a banner says so with a Retry button, instead of views quietly showing "All quiet".
- Returning to the dashboard tab no longer refetches and redraws every panel each time; it refreshes only when the data is more than 30 seconds old.
- The dashboard starts faster. Projects and the opened project's heartbeat arrive in one request (`/api/boot`), and the server reuses the parsed catalog, graph and project list until a file in them changes.
- "Copy resume line" in the command palette shows a confirmation, or a clear message when the clipboard is blocked.
- Markdown links that hide a `javascript:` scheme behind a tab or newline are dropped, and Map tooltips escape titles, descriptions and tags.
- The Map is drawn once per visit instead of twice, follows the OS theme in "Match system", and an unknown view address is rewritten to Today so Back does not bounce through it.
- `openBrowser` only launches plain loopback dashboard URLs, so `&`, `%` or quotes can never reach `cmd start` on Windows.
- The Claude panel kept working after `/clear`, `/resume` or `/branch` only until then: those commands end the conversation, not the session, and the panel stopped its refresh timer. It now starts a fresh session view and keeps refreshing.
- A commit message, `echo` or heredoc that mentioned `mental park` or `mental decide` no longer shows a false "Parked" or "Decision" receipt or resets the edit count. Only a real `mental …` call at the start of a command (or after `&&`, `;`, `|`) counts, and the inline chat card appears only on shell tool rows.
- The panel's Dashboard button no longer starts a second dashboard when one is already running for another project. It finds the running server from `~/.mental/dashboard.json` (falling back to port 3847), opens this project's Today view with a native link, and only starts a server when none answers.
- Panel buttons no longer leave unhandled errors when Claude cannot open the pane, and every gating hook now has an error handler, so `claude plugin validate --strict` is clean.
- Receipts and inline cards read the tool result when the host gives no `text`, so their titles show again.
- "Needs you" counts every open item, not just the first few the heartbeat lists, and no longer lists each verify item twice. Hiding an item is remembered by its file, so a retitle does not bring it back.
- Panel text is readable on light terminals and light Desktop themes: primary text keeps the host's colour, secondary text is dimmed, and accents use theme colour names instead of a fixed dark palette.
- The panel shows the real error when Mental cannot be read, instead of "heartbeat failed", and no longer waits up to a minute trying `mental` and `mental.cmd` on PATH when the plugin's own CLI fails.
- Writes from Claude Code, Codex and OpenCode are no longer labelled as Cursor. The rule and skill told every host to pass `--via cursor`; `mental install` now writes each host's own token into its copy (`claude-code` in `~/.claude`, `codex` in `~/.codex/AGENTS.md`, `opencode` in OpenCode's dirs, `cursor` in Cursor's), and copies several hosts share (`~/.agents`, `.github/skills`) say `--via <host>` next to the token list. Re-running `install` rewrites older copies even when the skill version has not changed.
- Session-start hooks now survive a Node reinstall or nvm switch and work in Cursor on Windows. `mental hooks on` writes `mental hooks session-start <host>` (resolved through PATH; `mental.cmd` on Windows) instead of an absolute path to `hooks/session-start.sh`.
- Session-start hooks now emit what each host reads: `additional_context` for Cursor and `hookSpecificOutput.additionalContext` for Claude Code, instead of raw status JSON that Cursor ignored. Output stays valid JSON under 4,000 characters by shortening long lists and strings rather than cutting bytes mid-token.
- Cursor no longer loads the Mental rule twice when the Mental Cursor plugin is installed: `mental install` skips and removes `~/.cursor/rules/mental.mdc`, and `mental doctor` warns while both are present.

### Changes
- MCP tool definitions now close their input schemas (`additionalProperties: false`) and carry `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) derived from each command's effects. Tool results include `structuredContent` with the same JSON as the text content, which is kept for older clients. Tool names are unchanged.
- `mental install --mcp` and `mental option mcp on` also register the server in Codex (`~/.codex/config.toml`, `[mcp_servers.mental]`) when `~/.codex` exists. Other tables in that file are left untouched, and turning MCP off removes only Mental's table.
- Dashboard styles define each colour once with `light-dark()` instead of a duplicated dark-theme block, and the remaining hard-coded colours are tokens, so the light theme has no dark-only colours. The project picker fits narrow panels, full-height areas use dynamic viewport units, and there is a phone breakpoint at 480px.
- The Mental panel in Claude Desktop and Claude Code is redesigned around what you need next. The top of the pane is where to pick up, Park and Hand off (Hand off leads when the context is nearly full), and what needs you as one button per item that opens it. Below are this session in one line, the clock, recent receipts, and Journal, Decisions, Notes and Threads to read in the panel. The terminal and Desktop now draw the same native panel instead of separate tab and card designs, the terminal pane scrolls instead of cutting to "+N more", and the terminal can browse and open entries too. Desktop uses the host's own text sizes, a primary button and Markdown on Claude Code 2.1.299 or later, keeps the logo as the only image, and drops the stat cards and looping animations.
- When Mental cannot be read, the band says why instead of "Not linked here".
- `mental install` rewrites session-start hook entries left by 0.12.1 and older when hooks are on; the old `session-start.sh` still works and forwards to the new command. Claude Code no longer gets a `PreCompact` entry, since `SessionStart` already fires after compaction and `PreCompact` output never reaches the model.
- `mental doctor` explains OpenCode's rule source: without `~/.config/opencode/AGENTS.md` it reads the Mental block in `~/.claude/CLAUDE.md`, and a new `rule-opencode-fallback` warning fires when `OPENCODE_DISABLE_CLAUDE_CODE` turns that fallback off. `install` still never creates that file, because doing so would stop OpenCode from reading `CLAUDE.md`.

## [0.12.1] - 2026-10-08

### Fixed
- The Claude Desktop panel no longer fights your scrolling. A render without an `isWorking` prop was treated as a change, which repainted the panel and re-rendered it in a loop, snapping the scroll back. The "starting" dashboard check also repaints only when its state changes.
- Starting the dashboard from the panel no longer opens and closes terminal windows in a loop on Windows. The dashboard runs detached with no console, so each `git` call it made per request (`git --version`, `rev-parse`, `remote get-url`, `check-ignore`, `ls-files`) flashed a console window. All child processes are now spawned with `windowsHide`, and a test enforces it.

## [0.12.0] - 2026-10-08

### Features
- Mental in Claude Desktop and Claude Code (2.1.287+): the Claude plugin ships a mod with a two-row band above the prompt (resume point, live pulse while the agent works, open attention and decision counts, a receipt when Mental writes) and a `/mental` pane with Now, Residue, Decisions, Session, and Time tabs. Park and Handoff put the request in the prompt rather than writing directly. In the Claude Desktop Code tab a Mental button with the brain logo sits in the prompt footer and opens a side panel of dashboard-style cards (resume point, this session, needs you, files touched, recorded in Mental, guardrails) that refreshes itself, animates in, and reorders to fit the session; in a terminal it docks in fullscreen at 110+ columns. Browse opens journals, decisions, notes, threads and the last hand-off inside the panel (click an item, then Back), a concern can be hidden from the footer without removing it from Mental, and the panel no longer repaints while you scroll. `mental doctor` adds a `claude-panel` row that warns when Claude Code is too old to show it. See [docs/install.md](docs/install.md#install-as-a-plugin-you-this-host). (#66)
- `mental heartbeat --passive` reads the thread without pinging the focused Track timer, so a panel that polls does not stretch a sit-down.
- The dashboard inspector keeps a history as you follow links between items. A back arrow, a breadcrumb trail (long trails collapse to `…`, click to expand), and stacked cards behind the drawer show where you came from, and clicking a crumb or a card jumps back to it. Each step is a browser history entry, so Back, Forward, `Alt+←`, and `Backspace` all move through the trail, and scroll position is restored when you return.
- `mental dashboard` is redesigned around one question: where does this project stand? **Today** leads with the resume point, open attention, recent guardrail decisions, and a 30-day journal activity stream. **Attention** and **Decisions** are boards, and **Library** is one filterable list of every note, decision, attention item, and journal. **Map** keeps the tag graph, **Sit-downs** appears only when Track is on, and **All projects** shows each catalog's last outcome and when it was last touched. Any item opens in a side inspector you can pin, with backlinks and related-by-tag. A command palette (`Ctrl/? K`) searches items, projects, and views, and keyboard shortcuts cover navigation. Light and dark themes follow the system, with a manual toggle. The layout works down to phone width. The server is still read-only with no dependencies; it adds `/api/activity`, plus `lastTouched` and `outcome` on `/api/projects`.
- `mental decide`, `mental attention`, and `mental note` require `--tag` (1–3 topic slugs) when creating a file. Omitting it on update leaves existing tags in place, so older files stay as they are. `mental doctor` warns `untagged` (exit 0) and lists files whose tags are missing or empty. The dashboard map defaults to a force graph of file dots and still has the Brain and Tree layouts.
- **Stale and superseded notes and decisions.** `mental supersede <path> --by <newer>` and `mental obsolete <path>` mark a note or decision as replaced or no longer true (`status: superseded` with a `superseded_by` pointer, or `status: obsolete`); `--restore` undoes it. Only the frontmatter changes, the file is never deleted, and journals stay untouched history. The replacement gets a `supersedes:` link. Marked files drop out of the heartbeat, brief, open-decision and conflict lists, are no longer offered as link candidates, and `mental search` shows them last with `superseded by <path>` / `obsolete`. `mental doctor` (with a model key) now also proposes superseded marks when two notes or decisions clearly replace one another; the newer file wins by date, and `--apply` is required to write. Both commands work without any model.
- The shipped agent rule and skill now cover `supersede` / `obsolete` and the `obsolete` status.
- **`mental doctor` repairs historical data with a decision model** (optional, needs a key): plain `mental doctor` now previews model-proposed topic tags for untagged files and typed links for older files (a `jev-repair` warn check; `next: mental doctor --apply`). `--apply` writes them (tags line and a `## Related` list only), `--limit N` sets files checked for links per run (default 10, max 200) and progress carries over between runs. `--offline` skips it; `--apply` without a model or on a personal slice with personal off warns and writes nothing. Findings never change doctor's exit code.
- **`mental brief`** (read-only, also an MCP tool): one paste-ready "continue this work" packet for a new agent or chat. It holds the resume line, last hop, branch and changed files, capped residue (needs eyes, in the air, later), open decisions, and the last few hops (`--hops N`, `--find WORD`, `--since park|handoff`; each hop shows its kind and the plan it ran against). No transcript is included. With a decision-model key, residue is ordered by relevance to the current branch and changes and clearly irrelevant items are hidden (counted under `hidden`); `--no-rank` skips the model and any failure falls back to the plain packet. The model sees only titles and descriptions, redacted.
- `mental search --rank` (optional, needs a key): re-orders hits by relevance to the query. It also asks which kind of file the question wants (decision, attention, note) and moves matching hits up half a level. It never drops a hit and falls back to the normal order on any failure.
- A zero-hit `mental search` with a key now falls back to the model reading the 24 freshest files (same filters, higher bar, output `broad: true`) when typo and stem variants find nothing, so paraphrases like "credentials" for "login" can still surface.
- `mental extract <file|->` (optional, needs a key): proposes actions, decisions and concerns from pasted meeting notes or a transcript. Dry run by default; `--apply --tag <slug>` writes each proposal as an attention item or open decision (re-running does not duplicate). The raw text is never stored, and lines are redacted before sending and before writing.
- **Write-time guards** (optional decision model, advisory only). `journal`, `handoff`, `decide`, `note`, `attention` and `park` writes may return `data.guard`: `secret` (the text looks like a credential; rotate it and rewrite the file), `resume` (`vague` or `missing`: the resume line is not an exact next step) and `suggestDecide` (a journal entry reads like a decision; record it with `decide`). `handoff` is now wrapped too. `mental show` adds `data.flags` (`instructions`) when stored text reads like instructions aimed at an agent. A write is never altered or blocked, text is redacted before sending, local pre-filters mean ordinary writes make no request, and the personal slice is skipped when `option decide personal off`. `mental doctor` keeps the global scans.
- **Multi-provider decision models.** `mental option decide` (alias `option jev`) now supports TypeSafe Jev, OpenAI Decisions (`gpt-6-luna`), Cloudflare Clef (`clef`, `clef-flash`; needs your account id) and a custom TypeSafe-shaped endpoint. Store several keys with `key <KEY> --provider P`, choose the active one with `provider P`, and set a `fallback` used when the active provider fails. Spend and the daily budget are shared across providers.
- Personal-slice notes may be sent to the model when a key is set (secrets are still redacted before sending); opt out with `mental option decide personal off`, which restores the old behaviour for `retag` and `doctor`.
- `mental retag [path] [--apply] [--limit N]` (optional, needs a Jev key): proposes one topic tag for each untagged file. It picks from existing tags (on 2+ files) and, for repos with few tags, frequent title words (marked `*` as a new topic). Dry run by default; `--apply` edits only the `tags:` line of matches at 70%+ confidence. Personal notes are included unless `option decide personal off`; content is redacted before sending.
- Duplicate triage is now one Choice question over all candidates ("which one already records this, or none") instead of one yes/no per candidate, so the write-time "similar" hint is cheaper and cannot flag several near-twins at once.
- Typed links: `relink` and `show` label each suggested link as `supports`, `supersedes`, `contradicts` or `depends_on` (plain `related` stays unlabelled), and `relink --apply` writes `- supersedes: [Title](path)`. The label is advisory and falls back to `related` on low confidence or failure.
- Optional **Jev** assist (TypeSafe AI System One, a fast typed-judgment API). Mental works fully without it; with a key it adds: search recovery when a query has zero hits (typo/variant expansion, then Jev keeps only relevant files, `data.recovered`), a "similar to existing" hint on `journal`/`decide`/`note`/`attention`/`park` writes (`data.similar`, never blocks the write), suggested links on `mental show` (`data.suggestedLinks`), and `mental relink [path] [--apply]` (dry run by default; `--apply` writes only high-confidence links under `## Related`). Everything fails open: no key, network error, timeout, or HTTP error leaves behavior unchanged. Set the key with `mental option decide key <KEY>` (config file only); `mental option decide off` mutes it. Without a key, `heartbeat` and a zero-hit `search` print a rate-limited (3 days per surface) reminder that Jev exists (`data.jev`); `MENTAL_NO_HINTS=1` silences it. Agents relay the hint but never set a key or enable Jev (the MCP `option` tool rejects `decide`/`jev`).
- `mental doctor` runs optional Jev content checks when a key is set (all warn-only, exit code unchanged): stale residue that looks resolved/obsolete, contradictory decisions, a missing or vague handoff `Resume:`, topic suggestions for untagged files (suggest only, never written), and files that may contain credentials (paths only; values are redacted before sending). Personal-slice notes are never sent; calls fail open and count toward the daily budget. `mental doctor --offline` skips them.
- Jev client generalised beyond yes/no: Choice and Score questions with model confidence (normalised, malformed answers dropped), token-aware request splitting under the API limits (`too-large` fails open), `retry-after` honoured on 429/529, a local usage ledger plus optional daily budget (`mental option jev budget <tokens>|off`, status shows today's spend), and answer caching keyed by model version. Groundwork for upcoming auto-topic, triage and guard features; no behaviour change for existing Jev surfaces.
- Dashboard map Graph redesign: files are grouped into visible topic bubbles (a file joins its largest topic tag; untagged files group by type), so the overview is readable instead of a ring of tiny dots. Labels appear by zoom level with collision culling, hovering a file fades everything but its links, clicking a bubble zooms into it, the tag chip row collapses to one line with "Show all N tags", and a small legend explains colour, size and fading. Brain and Tree are unchanged.
- Dashboard UX pass: collapsible overview (remembered) with a 2-line resume and "Show more", side-by-side pulse on wide screens, richer catalog rows (icon, 2-line title, status dot, tags), a draggable and keyboard-adjustable catalog splitter, ↑/↓ list navigation, an empty preview with quick-jump buttons, filled filter-chip states, and previously undefined `--shadow-xl` / `--ink-muted` tokens defined.
- `mental move <path> --to <project>` (and `attention --move-to <project>`) re-files an attention/decision/note into another bound project, preserving timestamp, frontmatter and body; warns on dangling links; `-2` suffix on name clash. `attention`, `decide` and `note` take `--project` to file into another bundle from any cwd (never mints a binding for the cwd). MCP: `move`, `project`, `move_to`.
- `mental list` and `mental search` page their results (default 50) with `--limit`, `--offset`, and `--all`, and report `total`, `returned`, `truncated`, and `nextOffset`. `--since` / `--on YYYY-MM-DD` filter by timestamp. Rows carry `timestamp`, `updated`, and `project`. MCP tools accept the same arguments.
- `mental list` and `mental search` take `--project <id|name|id-prefix>` to read one other bound project and `--all-projects` to read every binding; results are tagged with `project`, report `scope` / `projects`, and page over the union. MCP: `project`, `all_projects`.
- The heartbeat surfaces stale decisions and attention (open/deferred decisions, open/later attention untouched for 14+ days) as `stale` in JSON and a `Stale (> 14d)` text block, and the skill tells agents to propose resolving, deciding, or superseding them (#62).

### Changed
- **Breaking for early Jev users:** decision-model keys and URLs are now read only from `~/.mental/config.json`; the `MENTAL_JEV_KEY`, `TYPESAFE_API_KEY` and `MENTAL_JEV_URL` env vars are ignored, and a 401 no longer retries with a raw Authorization header. An existing `jev` config key migrates to the TypeSafe provider automatically.
- The shipped agent rule and CLI reference now cover optional Jev: the `data.jev` hint, `data.similar`, `relink`, `retag` and `jev-*` doctor advice. Agents never set or run `option decide` / `option jev`.

### Fixes
- OpenAI Decisions batches now cap at 10 questions per request (the documented limit) instead of 16. Verified the Cloudflare Clef response shape (`model`, `answers`, `usage`), which the adapter already handles bare or inside the REST `result` envelope.
- Jev, found in live testing: `mental doctor` no longer suggests a junk topic when the bundle has almost no tags (a topic needs at least 3 files and 0.7 confidence), and `relink` and `show` now find candidates from body text, not only titles, with a calibrated 0.75 link threshold. The secret guard keeps its own 0.9 bar.
- `mental search 2026-09-24` matches that date instead of AND-ing `2026`, `09`, and `24`. Results exclude nested `projects/` paths, and the index schema is rebuilt automatically.
- Heartbeat counts agree with `mental list` totals: nested attention/decision files are counted, and files without a `status` count as `open` (#67).
- `mental attention` warns (`warning` in JSON) when a new open item's title starts with `DONE`, `CLOSED`, `COMPLETE(D)`, or `CORRECTION`: settled facts belong in `note`/journal, not open residue. The skill documents the rule (#67).

## [0.11.0] - 2026-10-08

### Features
- The dashboard map groups by topic tag. Graph draws one hub per tag with its files around it, and Brain and Tree use those same tag hubs. Zoom and pan can move between the clusters.
- `mental dashboard` opens an optional read-only localhost explorer (`127.0.0.1:3847`, ephemeral fallback if busy) so a human can browse the catalog, explore an interactive 2D SVG mind map with D3.js (structured non-overlapping columnar layout per category, sticky drag-and-drop positioning, smooth organic cubic Bezier branch links, and collapsible branches), or peek at one file as rendered markdown. When Track is on, the page shows running clocks, today's stops, and a timeline of what was written during each sit-down. The CLI stays heartbeat-and-exit; agents keep `--json`.
- Interactive Mind Map clusters concepts by Open Knowledge Format (OKF) subject matter and frontmatter tags rather than file type, while preserving type-colored node indicators (🎯 Decision, 🚦 Attention, 📝 Note, 📓 Journal). Features high-signal cross-cluster links (markdown links, frontmatter `against` and `from` references, concept mentions, and shared tags across domains), responsive type filter chips, keyword/tag search filtering with real-time glowing matches, persistent selection highlights where connectors and related nodes remain illuminated after click, and a 1-click layout switcher between Organic Brain (dynamic force clustering with zero-overlap collision bounds where connected items gravitate together) and Structured Tree (neat columnar layout).
- `mental backup --out <dir>` packs this machine's OKF and identities into a portable directory (no sqlite, no hours, no machine paths). `mental restore --from` merges per UUID so dest-ahead work stays; `--replace --confirm REPLACE` is disaster-only for packed slices.

### Fixes
- Fixed "no file selected" message persisting after document selection by enforcing `[hidden] { display: none !important; }` across all components so specificity rules do not override hidden view states.
- Fixed mind map node crowding, overlap, and cluster collisions by replacing force simulations with a deterministic, structured radial/columnar layout with 600px cluster separation, 100px column gutters, 38px row gutters, and edge-to-edge hierarchical connecting lines.
- Fixed node dragging snapping back on mouse release by persisting drag coordinates in a pinned node store, disabling snap-back forces, and visually indicating pinned nodes with a dashed accent border.
- Fixed dashboard mind map failing to load in environments without hardware WebGL by bundling client-side D3.js v7.9.0 for universal SVG rendering without external CDNs.
- Fixed low-contrast "light on light" elements across Light and Dark themes, including form inputs, select dropdowns, status pills, and kind badges with WCAG AAA compliant contrast.
- Fixed layout collapse and word-wrapping in narrow viewports by making the reader pane responsive with proper min-widths and non-overlapping header rows.
- `mental dashboard` listens on IPv6 loopback (`::1`) as well as `127.0.0.1`, so Chrome's IPv6-first `localhost` does not get connection refused.
- CLI update check no longer treats a failed `npm view` (timeout, Windows `ENOENT`, junk stdout) as a successful check. Failures record `lastFailedAt` and retry after 15 minutes instead of locking out discovery for 24h/7d. Windows now spawns `npm.cmd` the same way install does. Envelope refresh uses the same 5s timeout as `doctor`.
- Personal-mode `list` / `search` no longer walk `~/.mental/projects` (project slices stay exclusive; `mental pulse` / dashboard project switcher remain the other-repos view).
- Park, handoff, and journal stop the sole remaining Track interval when none is focused (a nested `--new` hop can steal focus and stop, leaving the sit-down clock running). Two or more unfocused runners still skip.
- `mental restore` refuses a backup whose slice ids are not UUIDs, so a packed `id` cannot escape `~/.mental/projects`.
- `mental track --json` glance is compact (running + today's stops + counts). It no longer dumps nested `tasks[]` history, so agent hosts with a 64 KiB stdout cap can parse it. Full history is `mental track --history --json` or `mental track report`.
- Thrown errors under `--json` (install, handoff, journal) return a JSON envelope with `error.code` / `path` / `hint` instead of a raw Node stack. IO failures exit 4.
- `mental install` skips recopies when the dest skill version already matches the CLI (pass `--force` to recopy). `mental doctor --fix` still force-recopies.
- `mental install --project` writes only repo dests (`.github/skills/mental` and `.cursor/rules/mental.mdc`) so a sandboxed agent can vendor without home-dir access. `uninstall --project` is the matching inverse.
- Install continues past individual dest failures and reports `written` / `skipped` / `failed`.
- `mental doctor` warns `time-unclocked` when Track is on and today has a hop with no clock row. Hooks still do not start a clock.

### Changes
- Revamped dashboard UI/UX with professional developer-tool design system: systematic dark/light token hierarchy, responsive context hub with live status beacon, segmented view switcher with vector icons, keyboard shortcuts (`/` search, `Esc`), copy path/markdown actions with feedback, and accessible contrast.
- The localhost dashboard opens on where you left off: resume, last outcome, git, and the in-the-air, later, and unsettled titles. Catalog, sit-downs, and the open file sit in a two-pane workspace. Clocks stay collapsed until opened.
- Dashboard type labels are chips with the same emoji the CLI uses (📓 journal, 🚦 attention, 🎯 decision, 📝 note). Each kind has its own background and text color. The page title is Mental CLI Dashboard.
- The project mark is the brain emoji. The README and the Cursor plugin use `assets/logo.png`. The dashboard tab uses the same image. The previous pixel character is gone.
- Optional feature listings say what hooks and Track actually do: hooks load `mental status --json`; Track is a ledger until `mental track start`.

## [0.10.2] - 2026-09-09

### Fixes
- Unbound `search`, `list`, and `show` no longer walk every home project under `~/.mental/projects`. Until a write creates a UUID, glance returns an empty catalog (`show` is not-found). Leftover `./.mental` still imports only on write. `mental pulse` remains the cross-project view.

## [0.10.1] - 2026-09-08

### Features
- `mental track stop --billable suggested` records glance `suggested_billable` (elapsed to last heartbeat) instead of requiring the caller to copy that value by hand.

### Fixes
- `mental track report` includes running intervals with live wall and always emits `wall_minutes` plus `running` / `running_minutes`, so an unstopped clock is not a silent zero.
- `mental doctor` warns on a stale running interval (idle since last heartbeat) instead of listing it as a healthy info line.
- `--accept-stale` is a no-op, including under `--json`, so a hook or timer can pass it. `stop` already worked without the flag.

## [0.10.0] - 2026-09-07

### Features
- `mental doctor --fix` applies safe repairs only: recopies home skills/rules, purges leftover Balakit Mental wiring, and adds global git excludes. It does not write project `.cursor/rules`, does not enable hooks/MCP/track, and does not update npm or host plugins. After doctor, agents re-run `mental doctor --json`, then `mental doctor --fix --json` once if needed, and ask before `--project` or optionals.
- Doctor TTY and JSON print a portable `next:` command (`mental doctor --fix`, `mental install --project`, `mental-repair` / `mental-repair.cmd`, or `npm i -g`). ASCII only, no `&&`, same on Windows, macOS, and Linux.

### Fixes
- `mental doctor` treats `~/.cursor/rules/mental.mdc` as coverage (Cursor 2.1+ loads home rules). A missing file is an error, same as Claude's `~/.claude/rules/mental.md`. Project `.cursor/rules/mental.mdc` stays a warning for Cloud/CLI. TTY prints ⚠ for failed warn checks and ✖ only for errors, so warn-only still ends with `doctor clean`.

## [0.9.1] - 2026-09-06

### Fixes

- `mental install` writes the always-on rule to each host's documented path: `~/.claude/rules/mental.md` plus the CLAUDE.md managed block, `~/.codex/AGENTS.md`, and `~/.config/opencode/AGENTS.md` when that file already exists. Cursor still gets `~/.cursor/rules/mental.mdc` (not natively loaded) and a project `.cursor/rules/mental.mdc` on `mental install --project`. `mental doctor` fails when a load-true host file is missing and warns that Cursor global rules are not natively loaded. `mental uninstall` removes each destination and deletes a leftover empty AGENTS.md/CLAUDE.md so OpenCode can fall back to CLAUDE.md.

## [0.9.0] - 2026-09-01

### Features

- `mental-repair` provides a one-time, unshadowed migration path for existing Windows installs. It fingerprints Mental 0.7/0.8 launchers under `~/.local/bin`, quarantines only owned files, preserves unknown paths, verifies npm's current launcher, and restores the quarantine if verification fails.

### Changes

- npm is the sole owner of the `mental` executable. Fresh installs use the same `npm i -g`, `mental install`, and `mental doctor` commands in PowerShell, cmd.exe, Windows Terminal, Git Bash, macOS, and Linux. `mental install` now installs skills/rules/config only; it no longer self-updates, performs a second global npm install, or writes duplicate PATH launchers. Existing Windows installs from 0.8.1 or older run `mental-repair.cmd` once. Strict PowerShell policies can use npm's `.cmd` launchers.

- Node.js 22.13 or newer is now required, matching the unflagged `node:sqlite` runtime used by Mental Track.

### Fixes

- CI and the Release workflow run the full tests plus install recipes on Ubuntu, macOS, and Windows before publish. Windows verifies npm's `.cmd` launcher and bare `mental` from PowerShell, cmd.exe, and Git Bash. Dirty-profile tests cover rollback-safe 0.7/0.8 launcher repair. Paths canonicalize via native realpath; export `--out` walks NTFS identity so an 8.3 short-name destination inside the worktree is still refused. Lockstep file keys remain POSIX.

## [0.8.1] - 2026-08-31

### Fixes

- Windows install/upgrade no longer leaves a `mental` symlink (or raw copy) that ShellExecutes `cli.mjs` — the "how do you want to open this file?" dialog. `mental install` now writes `mental.cmd`, `mental.ps1`, and a Git Bash shim in both `~/.local/bin` and the npm prefix, and deletes the leftover link 0.7.x created. Agent paste and the setup skill no longer name `cli.mjs` as a command (that path is what agents ran). Developers on a git checkout use `npm run mental -- install`.

## [0.8.0] - 2026-08-30

### Features

- Track automatically records AI-generated private and customer-ready title/body fields alongside wall and billable time. Start is ensure-running; `--new` starts another clock. Park, journal, and handoff refresh the customer copy and default billable to wall in the same command. Missing copy returns a renderer-safe single-select question (`id`, plain prompt, short `{ id, label }` options, `allow_multiple: false`) with numbered-text fallback. Dated external exports contain customer descriptions, wall, and billable while omitting private detail. Existing user-time values migrate to first-class billable columns; `--user` remains a compatibility alias.

### Changes

- README, install, CLI, agents, why, and the agent procedure describe automated time capture, low-friction defaults, native structured questions only for genuine ambiguity, and steerable customer copy.

### Fixes

- Never-started is short wall (start → now under 2 minutes), not `last_seen ≈ started`. Overnight leftover still flags `stale_stop` without wiping user. Overlap detection treats a running interval as open through now.

- Update notice learns a new npm version within 24h when this CLI thinks it is current. The 7-day cache applies only while already behind. TTY prints the hint once per day; `--json` still includes `update` on every call. Failed npm lookups back off instead of retrying every command. Prerelease sorts below the matching release.

- Windows install no longer ShellExecutes `.mjs` files (the "how do you want to open this file?" dialog). `mental install` writes a `mental.cmd` shim that runs `node`, and self-upgrade re-invokes via `process.execPath`. The agent paste leads with `npm i -g` and forbids running `.mjs` as a command.

## [0.7.1] - 2026-08-29

### Features

- `mental decide` create requires `--body` (the why). Same `--title` without `--body` still updates. Decision files are title plus body — no Context/Options/Outcome placeholders.
- Search JSON includes `tokens` and `op` (`and` or `or`). Space-separated words are AND prefixes unless `--any`. MCP `q` may be a string array (union of queries). Quotes are not a phrase operator.
- Journal hops (`## HH:MM — title`) index as their own search rows (`journal/YYYY-MM-DD.md#HH:MM`). `mental show` that path returns the section. `list` stays one file per day.
- Search ranks Decision, then Note, then Attention, then Journal.
- Heartbeat TTY splits **Later** (`attention --status later`) from In the air. JSON adds `later` / `laterCount`. "Come back to this" / "note that for later" is this status — not a note.

### Fixes

- Attention create no longer writes `<why this would cost a reload if forgotten>` into the file. Title-only residue is allowed.

### Changes

- Skill and always-on rule: before proposing a flag, crate, or approach, search that name; rejected approaches are Decisions with a searchable title. Journal is not the graveyard of failed ideas.
- Skill and rule: "come back to this" / "for later" → `attention --status later --kind thread`. Never `note` for leftovers.
- Existing users upgrade with `npm i -g @balacode/mental` then `mental install` then `mental doctor`. Agent paste no longer skips those steps when Mental is already on PATH. Search index rebuilds on the next search; journals stay. Host plugin is a second channel.
- Agent install paste names `skills/mental-setup` vs `skill/mental`, fail-open, and no plugin MCP. README and install-doc pastes stay identical.
- Official product name is **Mental CLI** (short forms Mental / `mental`). Docs and agent skill/rule copy; binary, npm package, and repo stay `mental`.
- Official slogan is **I type mental**. Landing docs; npm/plugin descriptions still lead with the continuity promise.

## [0.7.0] - 2026-08-28

### Features

- Plugin skill is a CLI bootstrap (`skills/mental-setup/`). The full procedure lives in `skill/mental/` and is copied by `mental install`.

### Changes

- Native plugin no longer auto-starts clone MCP from `mcp.json` / `.mcp.json`. Use `mental install --mcp` for PATH `mental serve`. Breaking for plugin-only MCP users.

## [0.6.0] - 2026-08-28

### Features

- Single command catalog drives grouped help, `mental schema --json`, shell completions, and MCP `inputSchema`. Groups: Daily, Lookup, Write, Identity, Setup.
- Progressive help: `mental -h` is Daily (one screen); `mental --help` is all commands grouped; `mental <cmd> --help` and `mental help <cmd>` show that command with examples first, required vs optional, and enums.
- `mental schema --json` dumps the catalog (no auth, no network). `mental schema <cmd> --json` is one command.
- `mental completion bash|zsh|fish` prints a completion script from the catalog (does not write shell rc files).
- `mental --json` with no command is a heartbeat (exit 0). Non-TTY no-args without `--json` still prints help and exits 2.
- Unknown flags fail (exit 2, `unknown-flag`) instead of becoming silent booleans. Hint lists legal flags for that command.
- POSIX `--` ends option parsing (`mental search -- -label` is a query, not a flag).
- JSON errors include `error.hint` (copy-paste next argv). Usage failures exit 2. Human errors go to stderr; `--json` stays on stdout.
- `doctor --json` sets `ok: false` when process exit is 3 (error-level problems). Warn-only stays `ok: true`.
- `list` / `search` JSON include `truncated` and `total` (default cap 50).
- Heartbeat JSON includes `id` and `mode` so agents can skip a `where` round-trip.
- `mental heartbeat --json --fields resume,attention` masks keys. `--fields` with no value lists legal names.
- `--plain` / `--no-color`, plus `NO_COLOR` (any non-empty) and `TERM=dumb`: no emoji, no ANSI. `MENTAL_ASCII` still strips emoji only.
- TTY heartbeat footer: `more · mental doctor · mental search · mental --help`.
- TTY-only “did you mean” for unknown commands. Never auto-run. `--json` hard-fails with `unknown-command` and a Daily hint.

### Fixes

- `journal` requires `--resume` (no silent “Continue” default). Aligns with park/handoff and the skill.

### Changed

- Agent install paste tells the host to use only this client's plugin flow (do not run other hosts' `/plugin` / `copilot plugin` / Command Palette steps).
- Human install docs match Cursor Customize / local symlink, Claude slash vs CLI, and Copilot shell. No GitHub URL `/add-plugin`.
- Skill points agents at `--help` / `schema` instead of inlining a flag table (`skills/mental/references/cli.md`). Procedure stays in SKILL.md.
- MCP `inputSchema` is generated from the catalog for the existing session subset (identity and setup stay CLI). Journal MCP accepts `against`. Closed enums for `kind` / `status` where the CLI already has them.

## [0.5.1] - 2026-08-28

### Changed

- Release workflow publishes with `secrets.NPM_TOKEN` (`NODE_AUTH_TOKEN`) and `setup-node` `registry-url`. `workflow_dispatch` can republish HEAD when git tag `v$(package.json version)` already exists. Agent rule: a release is not done until that npm version equals the tag.
- Agent install paste no longer includes in-repo release lockstep. After doctor, agents ask about optional hooks and time tracking, and whether MCP is needed, with a one-liner for each. Still wait for yes this turn.

## [0.5.0] - 2026-08-28

### Added

- Optional time tracking as an isolated, default-off add-on. Hours live in bundle `time.sqlite` (never git, never the FTS cache). Durations are **wall** (sum of in-session elapsed) and **user** (human time inside that wall), rendered as `h:mm`. `mental option` flags track (per UUID), MCP, and hooks in `~/.mental/config.json`. `mental track` start/stop/focus/discard/report/export. Heartbeat `--json` may include a compact `data.track` sibling (ids only, no titles or hours); TTY heartbeat and pulse stay freeze without a timesheet. Park/handoff stop the focused interval only. The track skill lives in `optional/mental-track/` (not plugin `skills/`). Install and doctor return `optionals[]` with `needsConsent: true`. Agents must not enable a feature unless the user named it this turn.
- Product version lockstep: `package.json` is source of truth. Portable `plugin.json`, Cursor/Claude shims, the lockfile, and skill `metadata.version` must match. `node scripts/bump-version.mjs <semver>` writes them; `--check` (and `release.yml`) refuse drift. Marketplace plugin entries still omit `version` (Claude uses `plugin.json`).
- `mental doctor` warns when a Claude Code or Copilot plugin, or a copied skill, is behind this CLI. Probes `claude plugin list --json` / `copilot plugin list --json` (fail open if missing). Does not write host plugin caches. `MENTAL_SKIP_HOST_PLUGIN_CHECK=1` skips.

### Changed

- Skill `metadata.version` now tracks the product version (was `1.0.0`). Native plugin install is documented as a second channel: `mental install` refreshes CLI + skill copies, not the host plugin UI.

## [0.4.1] - 2026-08-27

### Added

- Every `--json` envelope may include an `update` sibling (`current`, `latest`, `hint`) when npm is ahead of this CLI. Agents tell the user once and suggest `mental install`. TTY prints the same hint. Backed by a 7-day cache under `${XDG_CACHE_HOME:-~/.cache}/mental/npm-latest.json` so ordinary commands never `npm view`; `MENTAL_SKIP_UPDATE_CHECK=1` still skips. `doctor` / `install` still check live.

### Fixed

- GitHub Release workflow no longer sets `setup-node` `registry-url`. That wrote a dummy `NODE_AUTH_TOKEN` and made npm skip OIDC trusted publishing (E404), so `0.3.1` and `0.4.0` never landed on the registry.

## [0.4.0] - 2026-08-27

### Added

- Attention kind `verify` — “agent produced this, human has not looked.” Heartbeat lists it first under **Needs eyes**. Cap still 7. Not a review queue.
- `Hops` on the TTY pulse = parks today (`hopsToday`). `delta.parks` stays since-last-pulse. Makes stealth switching visible without analytics.
- **Settled** on heartbeat: newest decided titles (cap 7, no bodies) so the next agent does not re-litigate.
- `--via <token>` on journal / park / handoff / attention / decide — short client token (`cursor`, `claude-code`, `copilot`, `codex`, `mcp`, `cli`). Rejects emails, URLs, paths, and session ids.

### Changed

- Ship a 256×256 PNG mark (`assets/logo.png`, ~29KB) instead of the 262KB traced SVG. README and Cursor plugin point at the PNG; the SVG is not in the package.
- README “Why this exists” and [docs/research.md](docs/research.md) now cite 2024–2026 agent-era studies (verification load, supervisory engineering, stealth context switching, the productivity–experience paradox) instead of 1998–2011 interruption papers as the primary proof. The ready-to-resume mechanism still maps to `park` / `handoff`.

## [0.3.1] - 2026-08-27

### Changed

- New Mental mark (`assets/logo.svg`) on the README and Cursor plugin. Editor chrome stripped; portable `plugin.json` still has no `logo` field (schema is closed).

## [0.3.0] - 2026-08-27

### Added

- `mental park --resume` — encode continuity at an interruption (default journal title `"Parked"`), optional attention in the same call, then heartbeat. For mid-hop context switches, not only planned closes.
- `mental handoff --title --resume` — planned task-boundary sugar: journal then heartbeat in one shot.
- `mental pulse` — compact cross-project rows from `bindings.json` (resume + residue/decision counts, no journal bodies) for multi-repo orchestration.
- Since-last-pulse delta counts on heartbeat / pulse / park / handoff (`${XDG_CACHE_HOME:-~/.cache}/mental/<uuid>.pulse.json`). Heartbeat stays read-only for the watermark; writers refresh it after computing the delta.
- Open-decision budget mirrors attention (cap 7 on heartbeat TTY and JSON; `attentionCount` / `openDecisionCount`; doctor warns when over).
- Doctor warns (exit still 0 if only warns) for attention and decisions left open/later/deferred longer than 14 days (`--days` override).
- First-class README: landing-page promise, measured numbers, and a docs hub (`docs/why.md`, `install.md`, `cli.md`, `agents.md`, `identity.md`, `benchmarks.md`, `research.md`).
- README research section + [docs/research.md](docs/research.md): Parnin/Rugaber resumption lag, Leroy attention residue, Mark interrupted-work stress — mapped to heartbeat, `Resume:`, and attention.
- Reproducible micro-benchmarks via `npm run bench` (`scripts/bench.mjs`) — CLI vs in-process heartbeat and search at 100 / 500 / 2,000 notes.

### Changed

- Agent Mental receipt is a markdown bullet list: `🧠 **Mental**` then `- emoji **Kind** › *action* › title`. No `────────` wrapper. Actions (italic, lowercase): Journal/Note `recorded`; Attention `recorded`/`resolved`; Decision `opened`/`decided`; Read `heartbeat`/`pulse`/`searched`/`showed`/`listed`.
- README is a landing page. Depth (install edge cases, full command table, Agent Plugins, remap) lives in `docs/`.
- SQLite index still writes `concepts` + `links` when Node’s `node:sqlite` has no FTS5 module. Search uses LIKE with title-first ranking; FTS5 + bm25 remains the path when the module exists. `INDEX_VERSION` is 3 so older caches rebuild.
- Discovery metadata for AI-tooling developers: npm `keywords` + author, plugin/marketplace keywords, skill tags (`coding-agents`, `mcp`, `cursor`, `claude-code`, …), and a README subtitle / works-with row (Cursor, Claude Code, Copilot, MCP, Agent Skills).
- README **Who writes** — agents journal / decide / record residue after `mental install`; humans are not expected to keep the log by hand. Same CLI if you want the pulse yourself. Not a hidden hook; not every chat turn.
- README rebuilt on the award-style 3-tier layout used by uv / Aider / Goose / Mem0: pitch + demo + quick start above the fold; highlights; who-writes table; research as proof not a lecture; FAQ for agents and humans; depth stays in `docs/`.

### Fixed

- `mental park --attention` upserts by title like `mental attention` (same-day retry no longer crashes after the journal write).
- `mental pulse` reads opted-in `./.mental` for `store=local` bindings instead of a stale home slice.
- Heartbeat decision cap keeps the newest open/deferred decisions (same newest-first order as attention).
- Pulse watermark writes fail open so an unwritable cache cannot fail park/handoff after a successful journal.

## [0.2.3] - 2026-08-26

### Added

- `mental doctor` checks npm for a newer `@balacode/mental` (warn only; fail open). `mental install` from a published install upgrades the global CLI when npm is ahead, then re-runs so skills match. `MENTAL_SKIP_UPDATE_CHECK=1` skips the network. Heartbeat never checks.

### Changed

- Agent Mental receipt wraps with a separator line (`────────`) instead of `</br>`, which printed as literal tags in Claude Code and other agents.

### Fixed

- `mental install` / `npm i -g` overwrites an existing global `mental` bin (npm 11 EEXIST). Leftover `@mental/cli` links no longer block `@balacode/mental`.

## [0.2.2] - 2026-08-26

### Added

- `mental install` finds leftover **Balakit** Mental skill/rule copies (fingerprint: `npx balakit doctor`, `mentalDataPolicy`, …) and deletes them before writing the standalone skill. Mental-only `<!-- BEGIN balakit -->` blocks are stripped. Journals and `./.mental` data are not deleted. `mental doctor` warns if any remain.

## [0.2.1] - 2026-08-26

### Changed

- Agent Mental receipt wraps with `</br>`, uses a markdown hard break after `🧠 Mental`, and prints indented `Kind: Verb` lines so Cursor chat does not collapse the block onto one line.

## [0.2.0] - 2026-08-26

### Added

- Ranked FTS search (`bm25`) with snippets, and SQL-side `--type` / `--status` / `--tag` / `--kind` filters so a typed query cannot be crowded out by untyped matches.
- `mental list` includes each concept's `description`; `--kind` filters attention on list and search.
- `mental show` returns `backlinks` from the derived link index (file-scan fallback).
- MCP `list` tool; search accepts the same typed filters as the CLI; tool results are compact JSON.
- Agent **Mental receipt** at the end of a turn that used the CLI: `<br>`, title `🧠 Mental`, then type lines (📓 journal, 🚦 attention, 🎯 decision, 📝 note, 🔍 read). Example in the skill; the always-on rule points at it. TTY writes use the same type emojis. `--json` stays ASCII (`MENTAL_ASCII=1` strips emoji).
- `mental install` copies the skill to `~/.config/opencode/skills/mental` (OpenCode).

### Changed

- README now shows the logo, npm (`@balacode/mental`), [Agent Plugins 1.0.0](https://agent-plugins.org/specification) packaging, and copy-paste install prompts for Cursor, Claude Code, VS Code, and GitHub Copilot.
- npm package is `@balacode/mental` (unscoped `mental` is taken). The CLI bin stays `mental`.

## [0.1.0] - 2026-08-26

First public release of the Mental CLI.

### Added

- Standalone Mental CLI: on a TTY, no args prints a one-shot heartbeat and exits; named commands are one-shot; agents use `--json`.
- UUID identity in `~/.mental/bindings.json`, with `remap` / `split` / `link` and `local --import` / `--move`.
- Attention residue (`mental attention`) and `journal --against` so heartbeat carries what is still in the air.
- Agent Plugins 1.0.0 package: root `plugin.json`, skill at `skills/mental/`, MCP at `mcp.json` (stdio `./bin/cli.mjs serve`).
- Cursor / Claude Code shims: `.cursor-plugin/plugin.json` (SVG logo) and `.claude-plugin/plugin.json` (`displayName: Mental`).
- `install --mcp` registers `serve`; `decide` updates by title so an open decision can close.
- Install, doctor, uninstall; hooks stay off by default.

[Unreleased]: https://github.com/afaraha8403/mental/compare/v0.6.0...HEAD
[0.6.0]: https://github.com/afaraha8403/mental/releases/tag/v0.6.0
[0.5.1]: https://github.com/afaraha8403/mental/releases/tag/v0.5.1
[0.5.0]: https://github.com/afaraha8403/mental/releases/tag/v0.5.0
[0.4.1]: https://github.com/afaraha8403/mental/releases/tag/v0.4.1
[0.4.0]: https://github.com/afaraha8403/mental/releases/tag/v0.4.0
[0.3.1]: https://github.com/afaraha8403/mental/releases/tag/v0.3.1
[0.3.0]: https://github.com/afaraha8403/mental/releases/tag/v0.3.0
[0.2.3]: https://github.com/afaraha8403/mental/releases/tag/v0.2.3
[0.2.2]: https://github.com/afaraha8403/mental/releases/tag/v0.2.2
[0.2.1]: https://github.com/afaraha8403/mental/releases/tag/v0.2.1
[0.2.0]: https://github.com/afaraha8403/mental/releases/tag/v0.2.0
[0.1.0]: https://github.com/afaraha8403/mental/releases/tag/v0.1.0

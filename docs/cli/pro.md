# Mental Pro commands

These commands sign in to Mental Pro, sync projects, manage profiles and links, share with a team, and check overlap. See [CLI commands](../cli.md) for global flags and exit codes.

## auth

Sign in, sign out, and see who is signed in on this computer. You can run it in any folder.

<!-- cli:auth -->
```text
mental auth login [--profile <name>] [--no-open] [--name <device>] | auth logout [--profile <name>] [--all] | auth status
```

| Flag | What it does |
| --- | --- |
| `--profile <value>` | Mental Pro identity profile (default: the default profile; a project uses the profile it is pinned to). Names: a-z, 0-9, -, up to 32 characters |
| `--no-open` | login: print the code and URL; do not open a browser |
| `--name <value>` | login: device name shown on the dashboard (default: host name) |
| `--token <value>` | login: use an existing device token instead of the browser. Pass `-` to read it from stdin (recommended: an argument shows in the process list). A fresh login sends the token to MENTAL_PRO_SERVER when that variable is set, so set it only to a server you trust |
| `--approve <value>` | login: approve another device's login code from this logged-in machine |
| `--all` | logout: revoke every device of the account (this one included), then remove the profile |
<!-- /cli -->

```bash
mental auth login --name laptop
```

`mental login` and `mental logout` are the short forms. They take the same flags and do the same work. `mental auth status` prints the same text as `mental pro status`.

## login

Sign this computer in to Mental Pro with a browser pairing code, a login token on `stdin`, or another computer's approval code.

<!-- cli:login -->
```text
mental login [--profile <name>] [--no-open] [--name <device>] | login --token - (token on stdin) | login --approve <code>
```

| Flag | What it does |
| --- | --- |
| `--profile <value>` | Mental Pro identity profile (default: the default profile; a project uses the profile it is pinned to). Names: a-z, 0-9, -, up to 32 characters |
| `--no-open` | Print the code and URL; do not open a browser |
| `--name <value>` | Device name shown on the dashboard (default: host name) |
| `--token <value>` | Use an existing device token instead of the browser. Pass `-` to read it from stdin (recommended: an argument shows in the process list). A fresh login sends the token to MENTAL_PRO_SERVER when that variable is set, so set it only to a server you trust |
| `--approve <value>` | Approve another device's login code from this logged-in machine |
<!-- /cli -->

```bash
mental login --name laptop
```

```text
Open https://app.getmental.dev/device and enter the code NFRB-PWGN
logged in to https://app.getmental.dev as profile default (device laptop, Pro active)
```

- Pairing codes expire after 10 minutes. Mental checks every 5 seconds at first. Pass `--no-open` to print the address and code without opening a browser.
- `--name` defaults to this computer's hostname. Mental keeps the first 64 characters.
- `--approve <code>` approves another computer's 8-letter pairing code from a computer already signed in.
- `--token -` reads a token from `stdin`. Passing a token directly as an argument prints a warning because arguments appear in process listings.
- `login` succeeds even before your Mental Pro subscription is active.

See [Set up sync](../pro/start.md) and [Computers and profiles](../pro/devices.md).

## logout

Revoke this computer's Mental Pro login and remove its local profile credentials.

<!-- cli:logout -->
```text
mental logout [--profile <name>] [--all]
```

| Flag | What it does |
| --- | --- |
| `--profile <value>` | Mental Pro identity profile (default: the default profile; a project uses the profile it is pinned to). Names: a-z, 0-9, -, up to 32 characters |
| `--all` | Revoke every device of the account (this one included), then remove the profile |
<!-- /cli -->

```bash
mental logout
```

```text
logged out of profile default
```

- When offline, `mental logout` still removes the local profile and warns you to revoke the computer in the web app.
- `--all` revokes every computer on the account. It fails offline and keeps the local profile so you can retry or revoke computers in the web app.
- Existing project links and teammate caches remain on disk until you run [`mental project unlink`](#project) or a later sync is refused.

See [Computers and profiles](../pro/devices.md).

## sync

Push local changes and pull updates from Mental Pro for the active project.

<!-- cli:sync -->
```text
mental sync [--project <prj_id>] [--background] [--confirm-deletes] [--accept-deletes | --keep-restored]
```

| Flag | What it does |
| --- | --- |
| `--project <value>` | Mental Pro project id to link to (needed when several match this origin) |
| `--background` | Quiet run used by the CLI itself; one at a time, never fails the caller; never confirms deletes |
| `--confirm-deletes` | Send held deletes: more than 20 local deletions, or more than 25% of the synced records, wait for this flag |
| `--accept-deletes` | After a restore: apply server deletes to restored files that were held (they move to conflicts/deleted/) |
| `--keep-restored` | After a restore: keep the held restored files and re-create their records on the server |
<!-- /cli -->

```bash
mental sync
```

```text
synced shop (prj_CIOeUysWmc4fbhwfPfwr): pushed 10, pulled 0
linked: created
```

- On first sync, Mental matches a project by git origin or creates one. SSH and HTTPS origins match, and GitHub paths ignore case. Without an origin, link a project first.
- Outside a git repository, run [`mental project link --create`](#project) once on your first computer. Then run `mental sync` on each computer.
- Linked projects can sync in the background after record writes, `heartbeat`, `brief`, and `status`. Set `MENTAL_PRO_BACKGROUND=0` to disable background sync.
- `sync` can exit `0` with held records, quota warnings, or a 14-day read-only grace period. Mental holds back suspected secrets, home paths, and records over 1 MiB. Fatal sync errors exit `1`. Multiple matches for one origin exit `2`.
- When two computers edit the same note, decision, or attention item differently, the server copy keeps the original path. Mental saves your copy under `conflicts/` and adds a private `verify` item.
- `--confirm-deletes` approves large deletions in either direction. Mental holds more than 20 deletions, or at least 5 that exceed 25% of synced records. It also holds deletion of all records when there are at least 3. Journal entries do not count.
- After [`mental restore`](identity.md#restore), server deletes on restored files wait for `--keep-restored` or `--accept-deletes`. Pass one or the other, not both.

See [How sync works](../pro/sync.md) and [Sync problems](../pro/troubleshooting.md).

## project

Link the active repository or personal folder to a Mental Pro project, or unlink it.

<!-- cli:project -->
```text
mental project link [--profile <name>] [--project <prj_id>] [--create] [--name <name>] | project unlink
```

| Flag | What it does |
| --- | --- |
| `--profile <value>` | Mental Pro identity profile (default: the default profile; a project uses the profile it is pinned to). Names: a-z, 0-9, -, up to 32 characters |
| `--project <value>` | Mental Pro project id to link to |
| `--create` | Create a new Pro project instead of looking for one (the personal bundle's single personal project, or a repo project) |
| `--name <value>` | Name for a project that `--create` makes (default: the local project name) |
<!-- /cli -->

```bash
mental project link --profile default
```

```text
linked shop to prj_CIOeUysWmc4fbhwfPfwr (existing). Run `mental sync`.
```

```bash
mental project unlink
```

```text
unlinked shop from prj_CIOeUysWmc4fbhwfPfwr. Local files and server data are untouched.
```

- `project link` matches an existing Mental Pro project by git origin and never creates one unless you pass `--create`.
- `--create` requests a new project. A second project for the same origin can cause ambiguous matches on other computers. Each account can have only one personal project.
- `--profile <name>` pins this project to a specific profile so changing the default profile does not affect it.
- `project unlink` removes local sync state and the teammate cache, not your records. Background sync stops until you link again or run `mental sync` manually.

See [How sync works](../pro/sync.md).

## pro

Show cached login, profile, subscription, project link, and sync warnings without contacting Mental Pro. This example shows the linked project before `project unlink`.

<!-- cli:pro -->
```text
mental pro status | pro report
```
<!-- /cli -->

```bash
mental pro status
```

```text
Mental Pro: logged in to https://app.getmental.dev as profile default (device dev_kQx3oMZxJTPd0bMivYdp).
Pro: active (as of 2026-12-26)
project: shop → prj_CIOeUysWmc4fbhwfPfwr
last sync: 2026-12-26T20:58:05.096Z (foreground) pushed 10, pulled 0
```

- Background sync does not refresh the cached `Pro:` line. Run [`mental sync`](#sync) in the foreground to refresh it.

See [How sync works](../pro/sync.md) and [Plans and limits](../pro/plans.md).

## profile

List, switch, or rename Mental Pro login profiles when you use more than one account on this computer.

<!-- cli:profile -->
```text
mental profile list | profile use <name> | profile rename <old> <new>
```
<!-- /cli -->

```bash
mental profile list
```

```text
* default  https://app.getmental.dev  acc_default00000000000  (1 project pinned)
```

- Profile names use 1 to 32 characters from `a-z`, `0-9`, and `-`, starting with a letter or digit.
- `profile list` shows the cached account ID and the number of pinned projects. It never prints login tokens.
- `profile use <name>` changes the default profile for unpinned projects only. Projects pinned with `mental project link --profile` keep their pinned profile.
- `profile rename <old> <new>` updates pinned project bindings automatically.

See [Computers and profiles](../pro/devices.md).

## team

Open the web app to join a team, share older records with teammates, or read cached teammate summaries offline.

<!-- cli:team -->
```text
mental team show [<handle>]
mental team join [--no-open]
mental team share <file|YYYY-MM-DD>…
```

| Flag | What it does |
| --- | --- |
| `--no-open` | team join: print the address; do not open a browser |
<!-- /cli -->

```bash
mental team join --no-open
```

```text
Team sync of acme/shop: https://app.getmental.dev/repositories/repo_HKPKPjuzKabi3kMKHQGg/team
A person joins or leaves on that page. After you join, run `mental sync` here, so that new notes are shared.
```

```bash
mental team share decisions/2026-12-26-use-idempotency-keys-for-payments.md
```

```text
shared with the team of acme/shop: 1
```

- `team join` requires a login. It points to the Team page or the repositories list if Mental has no cached repository ID. Join in the web app, then run [`mental sync`](#sync) on each computer. Only records created after that sync share automatically.
- `team share` syncs first, then shares older non-private records or whole `YYYY-MM-DD` journal days. It refuses a record whose newest text did not reach the server (`not_sent` in JSON), such as a held-back edit. A partial success exits `0`. If every requested item fails, it exits `1`.
- `team show [<handle>]` reads your last sync cache offline, marks teammates `fresh`, `stale`, or `dormant`, and fences teammate text as untrusted data. It omits teammate notes, which appear in `search`, `focus`, and `why`.

See [Share with your team](../pro/team.md) and [See what teammates do](../pro/awareness.md).

## focus

Record your active task, paths, and tags, then check for overlapping teammate work or recent commits by others.

<!-- cli:focus -->
```text
mental focus "<task>" [--path <file>]... [--tag <slug>]...
```

| Flag | What it does |
| --- | --- |
| `--path <value>` | Repo-relative file or folder you expect to touch. Repeatable. |
| `--tag <value>` | Topic slug (2–32 characters of a-z0-9_-). Repeatable. |
| `--via <value>` | Short client token (cursor, claude-code, copilot, codex, opencode, antigravity, mcp, cli). Not a session id. |
<!-- /cli -->

```bash
mental focus "Add idempotency key to POST /charges" \
  --path src/checkout/charges.js \
  --tag payments
```

```text
focus: Add idempotency key to POST /charges (src/checkout/charges.js)
no recent commits by others touch these paths
```

- Focus lasts 3 days and accepts up to 500 characters (teammates see the first 200), repeatable `--path`, and up to 10 `--tag` slugs.
- Mental saves focus only for a bound project. With team sync, it shows up to 3 related items and can start a background sync.
- Works without Mental Pro as a local 14-day git overlap check against remote-tracking branches. Run `git fetch` and set `git config user.email` so commits by others are recognized.

See [See what teammates do](../pro/awareness.md).

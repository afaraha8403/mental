# Set up sync

Connect two computers to Mental Pro so a note or next step written on your laptop appears on your desktop. This walkthrough takes about five minutes once Pro access is active.

## Before you start

You need Node.js 22.13 or newer and a GitHub account. You also need a git repository with Mental records on your first computer, such as Ada's `acme/shop` clone.

The npm package of Mental does not include Mental Pro yet. Install the preview build from GitHub on each computer you want to sync. This keeps your existing local records untouched.

## Step 1: Install the preview and ask for access

1. Install the preview build on your first computer.

```bash
npm i -g github:afaraha8403/mental
```

> [!WARNING]
> Update with the same command. `npm i -g @balacode/mental` installs the version without Mental Pro, and sync stops on that computer. The preview can show the same version number as the npm package. `mental pro status` works only in the preview.

2. Open `https://app.getmental.dev` in your browser and select **Continue with GitHub**.
3. If the top of the page shows **No Pro**, select **Request access** to ask for an account plan.

![The Home page in the web app showing the No Pro line, the Request access button, and Get started](../../website/public/docs/app-start-light.webp)

> [!NOTE]
> A maintainer turns Pro access on by hand during the preview, and Mental sends no email or notice when it starts. Reload `https://app.getmental.dev` from time to time. When Pro is active, the line **No Pro** is gone. The menu under your profile picture then shows the badge **Pro**.

You can connect your computer while you wait for Pro, or wait until Pro is active. If your repository already has a repository plan, you do not need an account plan.

## Step 2: Connect your first computer

1. Run `mental login` on your first computer and give it a clear name.

```bash
mental login --name ada-laptop
```

```text
Open https://app.getmental.dev/device and enter the code VHHP-FRVV
```

Without `--name`, Mental uses your computer's host name. In a terminal, Mental tries to open your browser unless you pass `--no-open`. Each code stays valid for 10 minutes.

2. Enter the code in the browser. Check the computer name, platform, network, and country, then select **Approve**.

![The Approve a device screen in the web app showing the code, device name, platform, network, country, and Approve or Deny buttons](../../website/public/docs/app-connect-light.webp)

The terminal prints confirmation once you approve:

```text
logged in to https://app.getmental.dev as profile default (device ada-laptop, Pro active)
```

`Pro not active` means you have no active account plan. Sign-in still succeeds, and a repository plan can still cover your sync.

## Step 3: Run your first sync

1. Go to your repository on the first computer and run `mental sync`.

```bash
mental sync
```

```text
synced shop (prj_Max1mRT6wLqkXI2xOKTN): pushed 4, pulled 0
linked: created
```

2. Run `mental pro status` to verify the link and last sync without using the network.

```bash
mental pro status
```

```text
Mental Pro: logged in to https://app.getmental.dev as profile default (device dev_DiFEIwlYE6uACgCDhNz5).
Pro: active (as of 2026-12-26)
project: shop → prj_Max1mRT6wLqkXI2xOKTN
last sync: 2026-12-26T20:43:29.905Z (foreground) pushed 4, pulled 0
```

3. Open the repository in the web app to confirm your records arrived.

![The Notes page in the web app with a list of synced notes and one of them open](../../website/public/docs/app-notes-light.webp)

Choose a note to read its full text. [The web app](app.md#notes) explains the search and the filters.

## Step 4: Connect your second computer

1. Install the preview build from GitHub on your second computer.

```bash
npm i -g github:afaraha8403/mental
```

2. Sign in on the second computer with its own name and approve the code.

```bash
mental login --name ada-desktop
```

3. Go to your clone of the same repository on the second computer and run `mental sync`.

```bash
mental sync
```

```text
synced shop (prj_Max1mRT6wLqkXI2xOKTN): pushed 0, pulled 4
linked: existing
```

Mental matches the project by its git `origin` URL and downloads the records from your first computer.

## Check that it worked

Run `mental` in the repository on your second computer.

```bash
mental
```

```text
[mental] Add the idempotency key to POST /charges, then run the checkout tests — open loops: Ask Ben who owns the refund webhook

Now     Found the double charge in checkout  (15:43)
Git     main (clean)
        f8241ca Initial checkout
Hops    0
In the air
  [thread] Ask Ben who owns the refund webhook
Unsettled
  none
Settled
  Use idempotency keys for payments
```

Your second computer shows the same next step, open loop, and settled decision from the first computer. Commands such as `mental heartbeat` and `mental journal` now trigger [background sync](sync.md).

## When your second computer already has Mental notes

If you already used Mental on the second computer before syncing, `mental sync` merges both sets:

- Records that exist on only one computer copy to the other.
- Records with identical text stay as they are.
- Mental combines journal entries from both computers.
- If both computers changed the same decision or note differently, Mental keeps the server copy in place. It saves your local copy under `conflicts/` and adds a `Sync conflict` attention item.

```text
synced shop (prj_Max1mRT6wLqkXI2xOKTN): pushed 0, pulled 4
linked: existing
conflicts: 1 — your version is under conflicts/, see the "Sync conflict" attention item(s)
```

Run `mental sync` on the first computer to pull the records that came from the second computer. See [How sync works](sync.md) to settle conflicts.

## Less common cases

### Approve a computer with no browser

On a remote server or headless computer, run `mental login --no-open` to print a code. Then approve that code from a computer that is already signed in:

```bash
mental login --approve GSPT-PRFG
```

See [Computers and profiles](devices.md) for token sign-in and managing connected computers.

### `mental sync` says Pro is not active

Before a plan starts, `mental sync` can register the project name and git origin, but it does not upload records:

```text
Pro is not active for this project. Nothing was synced.
Pro is not active for this project. Ask for it at https://app.getmental.dev. Local files are untouched.
```

Check the repository's **Plan** tab, then run `mental sync` again when a plan covers it. **Get started** disappears once you have a connected computer and a server project, even if no records have arrived.

### Sync notes outside a git repository

Notes saved outside any git repository live in your personal project. Run `mental project link --create` once outside a repository on the first computer, then run `mental sync`. On the second computer, `mental sync` outside a repository connects to that same personal project.

## Where to go next

- [How sync works](sync.md): background sync, conflicts, held deletes, and secret checks.
- [Share with your team](team.md): share notes and decisions with teammates on a GitHub repository.
- [Sync problems](troubleshooting.md): fixes for login and sync errors.

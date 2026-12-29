# Computers and profiles

Pair each computer with Mental Pro, manage or revoke connected computers, and keep a work and a personal account separate with profiles.

## Connect a computer

Run `mental login` on each computer that you want to sync. Pass `--name` to choose a label up to 64 characters instead of your hostname, or `--no-open` to skip opening a browser.

```bash
mental login --name ada-laptop
```

```text
Open https://app.getmental.dev/device and enter the code HVXH-NZJV
logged in to https://app.getmental.dev as profile default (device ada-laptop, Pro active)
```

1. Open `https://app.getmental.dev/device` in a browser signed in to your Mental Pro account.
2. Enter the 8-letter code within 10 minutes. Case, spaces, and the dash do not matter.
3. Verify the device name, platform, network, and country, then click **Approve**.

![The Approve a device screen showing the code, unverified device name, platform, network, country, safety warnings, and Approve or Deny buttons](../../website/public/docs/app-connect-light.webp)

The terminal saves device credentials in `~/.mental/pro.json`. If login warns about permissions, restrict the file to your account or run `mental logout`. The approval link never prefills the code. Mental posts a security notice and tries to email your verified GitHub address if one is available.

## Approve from another computer

To pair a headless server or remote computer without a browser on it:

1. Run `mental login --no-open --name ada-server` on the new computer and copy the 8-letter code.
2. On a computer that is already signed in, approve the code:

```bash
mental login --approve GSPT-PRFG
```

```text
approved the other device
```

The **Devices** page records which computer approved the new one. The same security notices apply.

## Rename or revoke a computer

Open **Devices** at `https://app.getmental.dev/devices` to manage paired computers.

![The Devices page showing two connected computers with Rename, Revoke, and Revoke all devices controls](../../website/public/docs/app-devices-light.webp)

- **Last seen:** each card says when Mental last heard from that computer, to within 10 minutes. A time that you cannot explain is a reason to revoke it.
- **Rename:** click **Rename** on a computer card and enter a name of 1 to 64 characters.
- **Revoke one computer:** click **Revoke**. If that computer approved other computers with `--approve`, optional checkboxes let you revoke them at the same time. Revoked computers stop syncing at once, keep their local files, and stay on the page in a closed list with a **Revoked** badge.
- **Sign out from the terminal:** `mental logout` deletes the local profile even if the server cannot revoke the device. If that happens, revoke it under **Devices**. Run `mental logout --all` to revoke every computer on the account. If you are offline, `mental logout --all` fails and keeps your local profile so you can retry.

## If you lose a laptop

> [!WARNING]
> Complete both steps below. Revoking a computer does not end browser sessions, and signing out browsers does not stop paired computers.

1. Open **Devices** in the web app and click **Revoke** on the lost computer. To revoke every computer, click **Revoke all devices** and type `REVOKE ALL`.
2. Open **Settings → Sign-in & security** and click **Sign out everywhere**. This ends every browser session, also on the lost computer.

Revocation stops new sync requests. Neither revocation nor signing out erases local notes or cached team copies. Use your operating system to lock or wipe the lost computer.

## Copied credentials alarm

Sync tries to renew a device token once it is 7 days old. First use of the new token retires the old one. For 30 minutes, Mental rejects the old token without raising an alarm.

After that, reusing it while its hash remains on file (normally 30 days) revokes the device. Mental shows **Credentials copied** on **Devices**, posts a security notice and prints:

```text
This device's credentials were copied to another machine, so both were signed out. Run `mental login` to sign in again.
```

Two common setup mistakes cause this alarm:

- Copying `~/.mental` (including `~/.mental/pro.json`) to a new computer instead of running `mental login`.
- Cloning a virtual machine or restoring a full home-directory backup while the original machine still runs.

What to do when you see it:

1. Open **Devices** and **Settings → Sign-in & security → Notices** to check for unknown computers.
2. If you spot an unknown computer, click **Revoke all devices** and **Sign out everywhere**.
3. Run `mental login` separately on each real computer. Never copy `~/.mental/pro.json` between computers.

## Use two accounts with profiles

Use profiles when one computer needs two Mental Pro accounts, such as work and personal. Profile names use 1 to 32 lowercase letters, digits, or hyphens, and start with a letter or digit.

Sign in to a second account under a named profile:

```bash
mental login --profile work
```

Check your saved profiles:

```bash
mental profile list
```

```text
* default  https://app.getmental.dev  acc_5Q99VcgWRNZVt4qSLWdU  (1 project pinned)
  work  https://app.getmental.dev  acc_p7pvhGobj5daThDB2ja8  (0 projects pinned)
```

The current service gives the CLI account IDs (`acc_…`), not GitHub names or email addresses. Choose clear profile names like `work` and `personal`.

Your first `mental sync` in a repository pins that repository to the current default profile. `mental sync` has no `--profile` flag. To pin a repository to another profile, link it directly:

```bash
mental project link --profile work
```

Other profile commands:

- Switch the default profile for new repositories: `mental profile use work`. Already pinned repositories keep their profile.
- Rename a profile and update its pinned repositories: `mental profile rename work client-a`.
- Sign out of one profile: `mental logout --profile work`. If you sign out of the default profile, the first remaining profile becomes the new default.

## Less common cases

### Sign in with an existing device token

For automation where interactive browser approval is not available, pipe an existing device token on stdin:

```bash
printf %s "$TOKEN" | mental login --token -
```

Do not pass the token as a command-line argument, because shell history and process lists expose it.

### Move a repository to another account

`mental project link --profile work` looks for an existing project on that account. If none exists, use `mental project link --profile work --create`. The next sync can upload your existing local notes, including private ones, to the new account. It does not delete copies from the old account.

## Where to go next

- [Set up sync](start.md): pair your first computer and run your first sync.
- [How sync works](sync.md): how changes travel and how conflicts work.
- [Sync problems](troubleshooting.md): login, profile, and copied-credentials errors.

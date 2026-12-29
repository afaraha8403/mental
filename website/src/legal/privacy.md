# Privacy

**In force from 29 December 2026.**

Mental keeps your project notes on your computer. Mental Pro is an optional hosted service. It copies your records between your computers, and it can share new records with your team.

**Mental Pro is not end-to-end encrypted.** Our server stores synced records as readable text, also the records that you mark private.

This notice covers the free Mental CLI, the website `getmental.dev` and Mental Pro at `app.getmental.dev`.

## Who we are

Balacode, in Toronto, Ontario, Canada, makes Mental and runs Mental Pro. In this notice, "we" means Balacode.

Our Privacy Officer answers questions, requests and complaints at [hello@balacode.io](mailto:hello@balacode.io).

If you use Mental Pro for an organization, that organization can have its own privacy notice.

## The free CLI

The free CLI has no account and no telemetry. Your journal, decisions, notes and time tracking stay in files on your computer. The free CLI makes two kinds of network request:

- **Update check.** Mental asks your npm registry for the latest version of `@balacode/mental`. The request holds none of your records. The registry sees your IP address, as with any request. Set `MENTAL_SKIP_UPDATE_CHECK=1` to turn the check off.
- **Decision models (optional).** If you set a provider key, Mental sends text from your records to the provider that you chose. Mental tries to remove secrets first, but it cannot find every secret. The privacy terms of the provider apply. Run `mental option decide off` to turn this off.

The local dashboard listens only on your own computer. Your coding agents and editors can also read your records. Their own privacy terms apply.

## The website and the web app

Cloudflare delivers both sites. To do that, it processes your IP address, your browser details and the address that you open.

We use no advertising, no analytics and no tracking across sites. We do not sell personal information. We do not share it for advertising.

The web app shows profile pictures from GitHub. Your browser gets them from GitHub, which sees your IP address.

The web app sets two cookies. Both are necessary to sign in:

| Cookie | Purpose | Lifetime |
| --- | --- | --- |
| `__Host-mtl_ghs` | Connects your GitHub sign-in to your browser | 10 minutes |
| `__Host-mtl_ses` | Keeps you signed in | 30 days |

Your browser can also remember your color theme and your choice of tabs in the docs. We do not receive these choices.

## What Mental Pro collects, and why

| Information | Purpose |
| --- | --- |
| GitHub user ID, login, verified primary email address and optional display name | Identify your account and send security notices |
| GitHub access tokens, encrypted | Check which repositories you can push to |
| Device name, platform, ID, who approved it, and when it was last in use | Connect your computers and let you revoke them |
| Browser details, shortened IP address and country of a sign-in or a device request | Let you check a request before you approve it, and protect your account |
| The IP address of a person who enters a wrong device code | Stop attempts to guess codes |
| Repository names, owners and your permission on them | List your repositories and decide who can use team sync |
| Project names and repository addresses | Connect the same project on different computers |
| One small icon, logo or favicon from a repository that you sync, if it has one | Show it as the picture of the repository, to you and to the people in its team sync |
| Your access request, its optional message, your plan and your notices | Manage the preview |
| Who turned team sync on or off, who joined, left or was removed, and when | Manage team sync |
| Synced records: text, author, device and time | Sync your records and give you an export |
| What you work on, only in team sync | Show it to the people who joined |
| Request logs: a request ID, the time, the kind of request, account, device, project and repository IDs, the result, counts and technical errors | Find and correct failures |
| Messages that you send us | Answer you |

Mental does not ask GitHub for your source code, diffs, issues or pull requests. If you write code or personal information into a record, that text reaches our server when you sync.

Our request logs do not hold your IP address, your email address, your tokens or the text of your records.

When you ask for access, we get an email with your GitHub login or email address, your account ID and your message.

## When information leaves your computer

- **Sign in.** Signing in with GitHub creates your account.
- **Connect a computer.** `mental login` sends the details of the device. It sends no notes.
- **Link or sync.** `mental project link` and `mental sync` can send the project name and the repository address, also without a plan.
- **Background sync.** After the first sync, Mental syncs the project in the background.

Sync does not send your time tracking, your configuration, your API keys, your login file or diffs. From the files of a repository, it sends only the one small icon in the table above.

Before an upload, Mental looks for secrets and for paths to your home folder. It holds a record back when it finds one. The check can miss a secret. It does not remove an earlier copy from the server. **Do not write passwords, tokens or keys into your records.**

## Who can read your records

**You.** Your connected computers, and each browser that is signed in to your account. An export holds the full text.

**Your team, only if you join.** Team sync is separate for each repository, and each person joins for themselves. After you join, Mental shares the new records that can be shared. It also shares what you work on: your branches, your last commit, the names of changed files, your focus, tags, plan and last outcome. The people who joined and can push to the repository on GitHub can download this. People who can push to the repository can also see who joined.

Older records stay unshared until you choose them. If you rename an old record and change much of it, Mental can treat it as new. Records marked `--private` never go to the team. They still go to your own space on our server. Read [Team sync](/docs/pro/team) before you join.

Mental checks access on GitHub about every 10 minutes. During an outage of GitHub, an earlier answer can count for up to one hour.

**Balacode.** The people who operate Mental Pro can technically read synced records. We do not read them in normal operation. We open them only when it is necessary to:

- help you, when you ask us to
- repair or recover the service
- investigate a security incident or abuse
- obey the law.

Then we look only at what the task needs.

**The companies that work for us.** Cloudflare runs our servers, databases, logs and email. GitHub does the sign-in and tells us your access. GitHub has its own [privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).

**Authorities.** We disclose information when the law requires it.

## Where information is processed

We work from Canada. Cloudflare and GitHub can process information in the United States and in other countries. The authorities of those countries can have legal access to it. We stay responsible for information that others process for us. Write to us to learn more about the safeguards.

## Our legal reasons

We use information to give you the features that you ask for, to protect the service, to answer you and to obey the law. Where the law requires consent, we ask for it. You can withdraw it for the future. Without a GitHub identity, we cannot give you a Pro account. The free CLI works without one.

Where the data protection law of the European Union or the United Kingdom applies, our legal bases are:

- our contract with you, for the features that you use
- our legitimate interest in a safe service that works
- your consent, where we ask for it
- our legal duties.

Mental checks repository access, plans, devices and limits automatically. A failed check can stop sync or revoke a device. Write to us if you think that a check is wrong. A person then looks at it.

## How long we keep information

| Information | Kept |
| --- | --- |
| Account, GitHub tokens, devices, plans and access requests | Until you remove them or delete your account |
| Your synced records | Until you delete them from the server |
| Copies that a team has | Until they are taken back or deleted |
| What you work on | Until it is replaced, or you leave the team sync |
| Browser sessions | 30 days, or until you sign out. Removed about a day later |
| Sign-in attempts and device codes | Valid for 10 minutes. Removed within about a day |
| Wrong device codes and export counts | About a day |
| Notices | 90 days after you read them. An unread security notice stays until you read it |
| Hashes of replaced device tokens | 30 days |
| Repository facts that nothing uses | Removed after 90 days |
| Deletion markers, without the text of the record | 30 days. Longer while a copy of your team waits to be removed |
| Request logs | Up to 7 days |
| Messages to us | As long as we need them to answer you |

Database backups of Cloudflare can hold deleted information for up to 30 more days. The end of a plan deletes nothing.

## Export and delete

**Export.** Open [Settings → Data](https://app.getmental.dev/settings/data) and click **Export my data**. You get your account details, your projects and the full text of your synced records. This works without a plan.

**Delete a record.** When you delete a decision, a note or an attention item, the next sync deletes it on the server. A journal entry is different: when you edit or delete it on your computer, the earlier copy stays on the server. To remove it from your team, mark the whole day private and sync.

**Leave a team sync.** You choose if your shared records stay with the team. If they stay, you can take them back later while the project is linked. What you work on is always removed. An admin who removes you makes the same choice.

**Delete the notes of a project.** Open the settings of the repository in the web app and click **Delete synced notes**. This also takes back what you shared from it. Your local files stay.

**Delete your account.** Open **Settings → Data**. We block access first. Then we take back what you shared, and delete your projects, records and account. If this stops halfway, a job tries again every hour.

These things stay after you delete your account:

- files and exports on your computers
- copies that teammates have. The next sync tells their computers to delete them, but we cannot force that
- the Mental app on GitHub. You can remove it in your GitHub settings
- plans and team syncs of repositories that other people use
- for a limited time, deletion markers, logs and backups. A team space also keeps your account ID, so that a late copy cannot come back.

## Security

All traffic uses HTTPS. The server stores device and session tokens only as hashes, and it encrypts GitHub tokens. Device codes work once and expire. The service limits how often a person can try to sign in or connect a computer.

No service is fully secure. Keep your own backups, and revoke a computer that you lost. If a breach affects your information, we tell you and the authorities as the law requires.

To report a security problem, write to [hello@balacode.io](mailto:hello@balacode.io).

## Your rights

You can ask us:

- what information we have about you, how we use it and who received it
- for a copy
- to correct or delete it
- to stop or limit a use of it.

Write to our Privacy Officer at [hello@balacode.io](mailto:hello@balacode.io). Do not send passwords or tokens. We can ask you to prove who you are. We answer within 30 days, or within a shorter time if the law sets one. If we must refuse, we say why. The law where you live can give you more rights.

You can also complain to a regulator:

- Canada: [Office of the Privacy Commissioner of Canada](https://www.priv.gc.ca/)
- Québec: [Commission d'accès à l'information](https://www.cai.gouv.qc.ca/)
- European Union: [your data protection authority](https://www.edpb.europa.eu/about-edpb/about-edpb/members_en)
- United Kingdom: [Information Commissioner's Office](https://ico.org.uk/)

## Children

Mental Pro is for adults. If a child gave us personal information, write to us and we delete it.

## Changes to this notice

We publish each change here with a new date. Before an important change to how we use your information, we tell you in writing at least 30 days earlier. If the law or a security problem makes that impossible, we tell you as soon as we can. We ask for your consent again where the law requires it.

## Contact

Privacy Officer, Balacode  
Toronto, Ontario, Canada  
[hello@balacode.io](mailto:hello@balacode.io)

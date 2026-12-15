# Mental CLI docs

Git records what changed. Mental records the resume. Your agents write it. You type `mental`.

## Start here

1. **Install.** [Install Mental CLI](./install.md). Run `curl -fsSL https://getmental.dev/install.sh | sh` (macOS, Linux) or `irm https://getmental.dev/install.ps1 | iex` (Windows). With npm: `npm i -g @balacode/mental`, then `mental doctor`.
2. **Open.** [Dashboard](./dashboard.md) in the browser. [Host UIs](./hosts.md) for the Claude panel or the Cursor sidebar.
3. **Look up.** [CLI reference](./cli.md) for a flag. [Decision models](./decide.md) only if you want a model key.

## The map

- [Why Mental CLI](./why.md). The contract, and what we refuse to be.
- [The research](./research.md). Verification load, supervisory work, stealth switching (2024–2026).
- [Optional time tracking](./track.md). Wall time and a customer export. Off until you turn it on.
- [For agents](./agents.md). Skill, rule, `--json`, MCP, receipts, fail-open.
- [Mental Pro (preview)](./pro.md). Optional sync across devices, teams and invites. Off until you run `mental login`.
- [Identity](./identity.md). UUID bindings, remap, split, `mental local`.
- [Benchmarks](./benchmarks.md). Measured numbers, and how to reproduce them.

Also in the repo, not on this site:

- [PLAN.md](../PLAN.md). Product spec.
- [skill/mental/SKILL.md](../skill/mental/SKILL.md). The procedure agents load.
- [CHANGELOG.md](../CHANGELOG.md). What shipped.

OKF markdown is the source of truth. SQLite is a derived cache. Agents call `mental … --json`. They do not grep YAML.

# Mental CLI docs

Your AI coding agents forget where you left off. Mental writes it down, so the next chat starts at the next step.

At each stopping point, your agent writes a [journal](./why.md#journal "A dated Markdown file. Each hop adds one section with what changed and the next step.") entry with the exact next step. You type `mental` to see where you are. If you are new, [install Mental CLI](./install.md) first, then read [why Mental exists](./why.md).

## Start here

1. **Install.** Follow [Install Mental CLI](./install.md).
   - macOS and Linux: `curl -fsSL https://getmental.dev/install.sh | sh`
   - Windows: `irm https://getmental.dev/install.ps1 | iex`
   - With npm: `npm i -g @balacode/mental`, then `mental doctor`.
2. **Open.** Open the [Dashboard](./dashboard.md) in your browser. For the Claude panel or the Cursor sidebar, read [Host UIs](./hosts.md).
3. **Look up.** Find a flag in the [CLI reference](./cli.md). Read [Decision models](./decide.md) only if you want to add a model key.

## The map

- [Why Mental CLI](./why.md). The problem, the contract, and what Mental refuses to be.
- [The research](./research.md). Verification load, supervisory work and stealth context switching (2024–2026).
- [Optional time tracking](./track.md). Wall time and a customer export. It stays off until you turn it on.
- [For agents](./agents.md). The skill, the rule, `--json`, MCP, receipts and [fail open](./why.md#fail-open "If Mental is missing or breaks, your coding work still continues.").
- [Mental Pro (preview)](./pro.md). Optional sync across devices and with your teammates. It stays off until you run `mental login`.
- [Identity](./identity.md). UUID bindings, remap, split and `mental local`.
- [Benchmarks](./benchmarks.md). Measured numbers, and how to reproduce them.

Also in the repo, but not on this site:

- [PLAN.md](../PLAN.md). The product spec.
- [skill/mental/SKILL.md](../skill/mental/SKILL.md). The procedure that agents load.
- [CHANGELOG.md](../CHANGELOG.md). What shipped.

The [OKF](./why.md#okf "The file format Mental writes: plain Markdown files with a short YAML header.") Markdown files are the [source of truth](./why.md#source-of-truth "The Markdown files are the record; Mental can rebuild everything else from them."). SQLite is only a cache that Mental builds from them. Agents call `mental … --json`. They do not grep YAML.

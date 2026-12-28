# Mental CLI benchmarks

When you come back to a repo, one number matters: how long until you know where you left off? This page shows how fast Mental CLI answers that question, and how to measure it on your own machine.

Mental CLI runs one command and exits. It is not a daemon, which is a background program that keeps running.

These numbers are measured, not estimated. Reproduce them:

```bash
npm test
npm run bench
```

`npm run bench` runs `scripts/bench.mjs`. The script builds an isolated git repo under a temp `HOME`. It seeds continuity records plus N notes, and reports p50 / p95. It never writes into your real `~/.mental`.

- **p50** is the median. Half of the runs were faster than this value.
- **p95** is the slow edge. 95 of 100 runs were this fast or faster.

## Snapshot (this repo)

Measured **2026-08-27** on Node **v22.14.0** (linux/x64, 4 CPUs), Mental CLI **0.2.3**. Each row is the **p50 of 21 runs** after 3 warmup runs. The p95 is in parentheses.

This Node build's `node:sqlite` has **no FTS5 module**. FTS5 is the SQLite extension for full-text search. Without it, the index still writes a SQLite `concepts` + `links` table. Search then uses a plain SQL **LIKE** match, with title matches ranked first. When FTS5 is present, search uses `MATCH` + `bm25` instead. bm25 is a standard formula that ranks results by relevance. In both cases, `--type` / `--status` / `--tag` / `--kind` apply before the result cap.

| Surface | p50 (p95) | Notes |
| --- | ---: | --- |
| `node spawn` (`node -e 0`) | 14.0 ms (14.6 ms) | Process overhead |
| `mental where --json` | 43.8 ms (45.2 ms) | Fresh Node process |
| `mental heartbeat --json` | 50.5 ms (51.2 ms) | The agent's reload |
| `mental status --json` | 60.1 ms (61.1 ms) | Heartbeat + notes + writes `status/current.md` |
| `mental list --type Decision --json` | 44.4 ms (46.4 ms) | Typed filter |
| `collectHeartbeat` (in-process) | 11.2 ms (12.0 ms) | Same function MCP calls after `mental serve` |
| `mental search --json` (100 notes) | 45.5 ms (46.6 ms) | 6 hits, `--type Note` |
| `searchBundle` (100 notes, in-process) | 0.47 ms (0.58 ms) | |
| `mental search --json` (500 notes) | 45.9 ms (47.2 ms) | 30 hits |
| `searchBundle` (500 notes, in-process) | 0.64 ms (0.82 ms) | |
| `mental search --json` (2000 notes) | 46.2 ms (47.5 ms) | 50 hits (result cap) |
| `searchBundle` (2000 notes, in-process) | 1.17 ms (1.28 ms) | |

### How to read the table

A fresh `mental heartbeat --json` takes about **51 ms** on this machine. **14 ms of that is Node starting**. The [heartbeat](./why.md#heartbeat "A quick read of where this repo stands: next step, last outcome, git, open items.") work itself takes **11 ms**. Search at 2,000 notes stays in the same CLI band (~46 ms), because process spawn takes most of the time. In-process search takes **1.2 ms**.

MCP (Model Context Protocol) lets a [host](./why.md#host "The app that runs your AI coding agent, such as Claude Code or Cursor.") call tools in a server process that stays running. Agents that can keep `mental serve` warm through MCP should do so. The work is cheap, and starting Node is most of the CLI cost.

## Does a fresh agent answer better with Mental?

`npm run eval:agent` asks new Claude Code sessions 8 questions about an invented photo shop: 7 that its records answer, and 1 that nothing answers. One group has Mental and the records. The other group has only the repository. The repository still contains an old email script that a later decision replaced.

Result on 28 December 2026 with Claude Haiku 5.5, 3 sessions for each question:

| Group | Right | Said "not recorded" | Wrong | Time per question | Total cost |
| --- | --- | --- | --- | --- | --- |
| Without Mental | 3 of 24 | 20 | 1 | 3.5 s | $0.026 |
| With Mental | 24 of 24 | 0 | 0 | 5.2 s | $0.070 |

The 3 right answers without Mental are the question that nothing answers. An earlier run with the older rule text got 13 of 16 with Mental. In the 3 misses the agent did not search, so the rule now tells it to search before it answers.

This is a small test on short, clear records. The questions are ones that the records can answer, so it shows that agents find and use records. It does not show how much time Mental saves in a real project. The script needs a signed-in `claude` command and uses tokens on your account.

## What we measure

- **CLI rows**: `spawnSync(process.execPath, ["bin/cli.mjs", …])`. Humans and shell-using agents call Mental CLI this way.
- **In-process rows**: an `import` of `collectHeartbeat` / `searchBundle`. `mental serve` runs this way after the MCP process is up.
- **Search**: the query `needleword` with `--type Note`, against N seeded notes. Every 17th note is a hit. The hit count is what the CLI returned, capped at 50 (the default `--limit`).

## What we do not claim

- Not a comparison against another product. Mental CLI's job is continuity, not grep-replacement throughput.
- Not an FTS5 bm25 number on this host. This Node binary has no `fts5` module. The fallback has tests, and the numbers above use it.
- Not your machine. Cold disk, antivirus, and a larger journal will move the p50. Run `npm run bench` and trust that output.

## Tests

```bash
npm test
```

The automated tests on this revision cover:

- Identity: move, SSH ≡ HTTPS, two clones, fork, worktree, monorepo.
- Leftover import.
- Search filters and title ranking.
- Plugin schemas.
- Version lockstep.
- Install / doctor / uninstall.
- Heartbeat.
- MCP tools.
- Optional time tracking.

The tests cover FTS5 versus the LIKE fallback. They do not measure Windows timings.

Zero runtime npm dependencies. Node `>=22.13`.

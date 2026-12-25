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

Measured **2026-12-24** on Node **v26.13.0** (linux/x64, AMD Ryzen 5 7640HS, 12 CPU threads), Mental CLI **0.17.2**. Each row is the **p50 of 21 runs** after 3 warmup runs. The p95 is in parentheses.

This Node build includes **FTS5**, the SQLite extension for full-text search. Search uses `MATCH` + `bm25`, a standard formula that ranks results by relevance. When a Node build has no FTS5, search uses a plain SQL **LIKE** match, with title matches ranked first. In both cases, `--type` / `--status` / `--tag` / `--kind` apply before the result cap.

| Surface | p50 (p95) | Notes |
| --- | ---: | --- |
| `node spawn` (`node -e 0`) | 19.0 ms (22.5 ms) | Process overhead |
| `mental where --json` | 39.9 ms (42.2 ms) | Fresh Node process |
| `mental heartbeat --json` | 50.9 ms (53.0 ms) | The agent's reload |
| `mental status --json` | 54.5 ms (57.0 ms) | Heartbeat + notes |
| `mental list --type Decision --json` | 46.5 ms (51.7 ms) | Typed filter |
| `collectHeartbeat` (in-process) | 5.79 ms (6.73 ms) | Same function MCP calls after `mental serve` |
| `mental search --json` (100 notes) | 51.5 ms (53.2 ms) | 6 hits, `--type Note` |
| `searchBundle` (100 notes, in-process) | 1.31 ms (1.78 ms) | |
| `mental search --json` (500 notes) | 55.9 ms (59.2 ms) | 30 hits |
| `searchBundle` (500 notes, in-process) | 3.25 ms (4.20 ms) | |
| `mental search --json` (2000 notes) | 71.9 ms (76.1 ms) | 50 hits (result cap) |
| `searchBundle` (2000 notes, in-process) | 11.1 ms (14.0 ms) | |

### How to read the table

A fresh `mental heartbeat --json` takes about **51 ms** on this machine. **19 ms of that is Node starting**. The [heartbeat](./why.md#heartbeat "A quick read of where this repo stands: next step, last outcome, git, open items.") work itself takes **6 ms**. Search grows slowly with the project: about **72 ms** at 2,000 notes, of which **11 ms** is the search. Before each search, Mental checks the size and time of every file, so a result always comes from the current files.

MCP (Model Context Protocol) lets a [host](./why.md#host "The app that runs your AI coding agent, such as Claude Code or Cursor.") call tools in a server process that stays running. Agents that can keep `mental serve` warm through MCP should do so. The work is cheap, and starting Node is most of the CLI cost.

## A large project on Windows

On Windows, a virus scanner can check each file that a program opens. File reads then cost more than on Linux. Since 0.17.2, Mental reads only the files that changed since the last command.

Measured on one Windows PC with Microsoft Defender on, in a project with about 1,200 Markdown files. "Before" is 0.17.0. "After" is the last test build before 0.17.2.

| Command | Files read before | Files read after | Time before | Time after |
| --- | ---: | ---: | ---: | ---: |
| `mental heartbeat --json` | 1,067 | 0 | 1,064 ms | 385 ms |
| `mental status --json` | 2,284 | 1 | 2,274 ms | 528 ms |
| `mental brief --json` | 2,362 | 0 | 1,684 ms | 372 ms |
| Session-start hook | 2,284 | 0 | 2,171 ms | 353 ms |

The "after" columns are for a project that did not change since the last command. The first command after an upgrade reads every file once.

In the same test, 60 commands ran at overlapping times. Before, 50 of them failed. After, none failed.

To measure your own project, run this in a checkout of the Mental repo:

```bash
node scripts/bench-io.mjs --cwd <your repo>
```

The script works on a temporary copy of the project's Mental files. It does not change your project.

## What we measure

- **CLI rows**: `spawnSync(process.execPath, ["bin/cli.mjs", …])`. Humans and shell-using agents call Mental CLI this way.
- **In-process rows**: an `import` of `collectHeartbeat` / `searchBundle`. `mental serve` runs this way after the MCP process is up.
- **Search**: the query `needleword` with `--type Note`, against N seeded notes. Every 17th note is a hit. The hit count is what the CLI returned, capped at 50 (the default `--limit`).

## What we do not claim

- Not a comparison against another product. Mental CLI's job is continuity, not grep-replacement throughput.
- Not a number for the LIKE fallback. This Node binary has FTS5, and the numbers above use it. The fallback has tests.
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

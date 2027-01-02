# How fast Mental is

Most Mental commands run once and exit, with no required background daemon. This page shows measured command times and how to repeat the tests on your computer.

## How much time a command costs

A fresh `mental heartbeat --json` took about **51 ms** on our test computer. Starting Node alone took **19 ms**. Search across 2,000 notes took about **72 ms**.

In a running process, the [heartbeat](glossary.md#heartbeat) function took about **6 ms** and search across 2,000 notes took about **11 ms**. These separate measurements exclude Node startup and the cost of a complete [MCP server](agents/mcp.md).

Measured **2026-12-24** on Node **v26.13.0** (linux/x64, AMD Ryzen 5 7640HS, 12 CPU threads), Mental **0.17.2**. Each row is the **p50 of 21 runs** after 3 warmup runs, with **p95** in parentheses.

| Surface | p50 (p95) | Notes |
| --- | ---: | --- |
| `node spawn` (`node -e 0`) | 19.0 ms (22.5 ms) | Process overhead |
| `mental where --json` | 39.9 ms (42.2 ms) | Fresh Node process |
| `mental heartbeat --json` | 50.9 ms (53.0 ms) | The agent's reload |
| `mental status --json` | 54.5 ms (57.0 ms) | Heartbeat and notes |
| `mental list --type Decision --json` | 46.5 ms (51.7 ms) | Typed filter |
| `collectHeartbeat` (in-process) | 5.79 ms (6.73 ms) | Same function MCP calls after `mental serve` |
| `mental search --json` (100 notes) | 51.5 ms (53.2 ms) | 6 hits, `--type Note` |
| `searchBundle` (100 notes, in-process) | 1.31 ms (1.78 ms) | |
| `mental search --json` (500 notes) | 55.9 ms (59.2 ms) | 30 hits |
| `searchBundle` (500 notes, in-process) | 3.25 ms (4.20 ms) | |
| `mental search --json` (2000 notes) | 71.9 ms (76.1 ms) | 50 hits (result cap) |
| `searchBundle` (2000 notes, in-process) | 11.1 ms (14.0 ms) | |

- **p50** is the median: the 11th time when sorted from fastest to slowest.
- **p95** is the 20th time in this set of 21 runs.

## A large project on Windows

On Windows, antivirus scanners can make file reads expensive. Mental 0.17.2 reuses cached data for unchanged files. In this test, heartbeat time fell from **1,064 ms** to **385 ms**.

We measured a project with about 1,200 Markdown files on one Windows PC with Microsoft Defender on. "Before" is 0.17.0, and "After" is the last test build before 0.17.2. Each time is the median of 5 runs. The script counts Markdown reads, including repeated reads of the same file.

| Command | Markdown reads (before → after) | Time (before → after) |
| --- | ---: | ---: |
| `mental heartbeat --json --passive` | 1,067 → 0 | 1,064 ms → 385 ms |
| `mental status --json` | 2,284 → 1 | 2,274 ms → 528 ms |
| `mental brief --json --hops 8` | 2,362 → 0 | 1,684 ms → 372 ms |
| `mental hooks session-start claude-code` | 2,284 → 0 | 2,171 ms → 353 ms |

The "After" numbers are for an unchanged project with a warm cache. A separate check ran 5 groups of 12 concurrent `mental status --json` commands. Of those 60 calls, 50 failed before and none failed after.

To measure your own project in a checkout of the Mental repository, run:

```bash
node scripts/bench-io.mjs --cwd <your-repository>
```

The script needs a project in the home store. It works on a temporary copy of the project's Mental files.

## Run the benchmarks on your computer

These numbers are measured, not estimated. Repeat them in a checkout of the repository:

```bash
npm test
npm run bench
```

`npm run bench` runs `scripts/bench.mjs`. It creates an isolated git repository under a temporary `HOME`, seeds continuity records plus N notes, and reports p50 and p95. It never writes into your real `~/.mental`.

## Does a fresh agent answer better with Mental?

`npm run eval:agent` asks new Claude Code sessions 8 questions about an invented photo shop: 7 that its records answer, and 1 that nothing answers. One group has Mental and the records. The other group has only the repository. The repository still contains an old email script that a later decision replaced.

Result on 28 December 2026 with Claude Haiku 5.5, 3 sessions for each question:

| Group | Right | Said "not recorded" | Wrong | Time per question | Total cost |
| --- | --- | --- | --- | --- | --- |
| Without Mental | 3 of 24 | 20 | 1 | 3.5 s | $0.026 |
| With Mental | 24 of 24 | 0 | 0 | 5.2 s | $0.070 |

The 3 right answers without Mental are the question that nothing answers. An earlier run with the older rule text got 13 of 16 with Mental. In the 3 misses the agent did not search, so the rule now tells it to search before it answers.

This is a small test on short, clear records. The questions are ones that the records can answer, so it shows that agents find and use records. It does not show how much time Mental saves in a real project. The script needs a signed-in `claude` command and uses tokens on your account.

## How we measure

- **CLI rows** call `spawnSync(process.execPath, ["bin/cli.mjs", …])`, the same way people and shell-using agents run Mental.
- **In-process rows** call `collectHeartbeat` and `searchBundle` directly, without going through `mental serve`.
- **Search** runs the query `needleword` with `--type Note` against N seeded notes, where every 17th note is a hit. Results stop at 50, the default `--limit`.
- **Freshness** checks file size, modification time, and change time. The script waits 2.5 seconds after creating notes, then rebuilds the index before timing searches.
- **Index backend** uses SQLite **FTS5** (`MATCH` and `bm25` relevance ranking) on this Node build. SQLite without FTS5 uses **LIKE**, with title matches first within each record type. Without SQLite, Mental scans Markdown. The filters `--type`, `--status`, `--tag`, and `--kind` apply before the result cap.

## What these numbers do not claim

- Not a comparison against another product. Mental handles continuity, not grep-replacement throughput.
- Not a number for the LIKE fallback. This Node binary includes FTS5, and the snapshot uses it. Automated tests cover the fallback.
- Not your computer. Cold disk, antivirus software, and a larger journal shift the p50. Run `npm run bench` and trust that output.

## Tests and runtime requirements

Run the automated test suite with `npm test`. On this revision, it covers:

- Identity: move, SSH ≡ HTTPS, two clones, fork, worktree, and monorepo.
- Leftover import.
- Search filters, title ranking, and FTS5 versus the LIKE fallback.
- Plugin schemas and version lockstep.
- Install, doctor, and uninstall.
- Heartbeat, MCP tools, and optional time tracking.

The test suite does not measure Windows timings. Mental ships with zero runtime npm dependencies and requires Node `>=22.13`.

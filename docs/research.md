# The research behind Mental

Mental treats **continuity** as a problem in its own right, separate from typing speed. This page connects studies of AI-assisted development and interruptions to Mental's design.

Git records what changed, but the next agent may not see the previous chat. After a [hop](glossary.md#hop), you may need to reconstruct what you asked for, what you checked, and what still needs work.

The studies, preprints, and industry reports below examine supervision, verification, and switching tasks. None tested Mental. Mental gives the next human or agent three cues:

- A [resume](glossary.md#resume) line.
- The [decisions](glossary.md#decision) that git cannot see.
- The [residue](glossary.md#residue) still in the air.

## How the findings map to Mental

These are design choices, not measured effects of Mental.

| Finding | Mental feature |
| --- | --- |
| Supervisory engineering work (Vella and Blincoe) | `mental decide`, `--against PLAN.md`, and journal bodies holding only what git cannot explain |
| Frequent AI use (DORA) | `mental` and `mental heartbeat --json` show the resume line, last outcome, git state, residue, and unsettled decisions |
| Ready-to-resume plan (Leroy & Glomb) | `mental park --resume` for an interruption and `mental handoff --title … --resume …` for a planned close |
| Verification work (Fan, METR review time) | The [heartbeat](glossary.md#heartbeat) shows `verify` items first under [Needs eyes](glossary.md#needs-eyes). The three attention groups share a limit of 7 items. |
| Deferred thread ("come back to this") | Set `--status later` on a `thread` to show it under **Later** instead of saving a [note](glossary.md#note). |
| Switching between windows (Sergeyuk et al.) | The terminal heartbeat shows **Hops** as parks today (`hopsToday`), not a count of window switches. |
| Several repositories and agents (orchestration load) | `mental pulse` for compact rows, `--via` for the [host](glossary.md#host), and fresh heartbeats when another agent writes |
| Control, don't vibe (Huang) | **Settled** lists the newest decided titles on the heartbeat (cap 7, titles only) |
| Job resource vs demand dump (Feng) | [Fail open](glossary.md#fail-open), no automatic journaling on every turn, and hooks off by default |

`mental why` lists records anchored to a path, a commit, or `path:line`. It also reads `Mental-Decision` trailers in commit messages.

## Coding shifted from writing to supervising

[Vella and Blincoe (2026)](https://arxiv.org/abs/2605.23135) surveyed professional engineers six months apart. They matched 95 respondents across the two surveys (158 eligible respondents in the first, 101 in the second). At the second survey, **82%** reported spending less time writing code. The authors call the shift toward directing AI, evaluating its output, and correcting it **supervisory engineering work**.

They also named the **productivity–experience paradox**. At each survey, **84%** of continuing users reported higher productivity. Among matched respondents, the share reporting worse developer experience in at least one dimension nearly doubled (**14% → 27%**). Feedback loops improved, but declines in ratings for flow and cognitive load were not statistically significant.

[Chen, Talwalkar, Brennan, and Neubig (2025)](https://arxiv.org/abs/2507.08149) compared a copilot with a coding agent in a controlled study. Task correctness rose from **25% to 60%**, a gain of **35 percentage points**. For correct solutions, measured user effort roughly halved. The researchers counted the whole task for the copilot and only instruction time for the agent. Participants reported less cognitive load but still wanted to understand the agent's work.

[Huang, Reyna, Lerner, Xia, and Hempel (2025, revised 2026)](https://arxiv.org/abs/2512.14012) observed 13 developers and surveyed 99. Participants described how they retained **control** over design and implementation by choosing what to delegate and checking the results.

Mental gives you a place to record constraints, the next action, and what remains unverified without copying the chat transcript.

## Speed is not the same as continuity

[Paradis et al. (ICSE-SEIP 2025)](https://doi.org/10.1109/icse-seip66354.2025.00060) ran a Google randomized controlled trial (RCT) with 96 full-time engineers on a complex enterprise task. They estimated about **21%** less time on task with Google's internal AI features from summer 2024. The confidence interval was wide.

[Becker et al. / METR (2025)](https://arxiv.org/abs/2507.09089) ran an RCT with **16** experienced open-source developers on **246** real issues. They mostly used Cursor Pro with Claude 3.5/3.7 Sonnet (Feb–Jun 2025):

- Before starting tasks, developers predicted a **24%** reduction in completion time.
- After the study, they estimated a **20%** reduction.
- Measured completion time was **19% longer**.
- The screen labels showed less time writing and searching, and more time **prompting, waiting, and reviewing**.
- Developers accepted **under 44%** of Cursor generations. The researchers lacked acceptance data for three developers.
- In a subset of 44 issues with labeled recordings, about **9%** of AI-assisted time went to reviewing and cleaning AI output.

The study did not isolate the cost of resuming work in another session. Mental aims to reduce repeated work by recording what you already checked.

[DORA 2025](https://dora.dev/dora-report-2025/) surveyed nearly 5,000 professionals. **90%** reported using AI at work, with a median of **two hours a day**. More than **80%** said it increased productivity, while **30%** reported little or no trust in AI-generated code.

## Verification load and fatigue

[Fan, Liu, Pan, and Zhang (CHI 2026)](https://doi.org/10.1145/3772318.3791176) held the model fixed and changed only the interface: inline, chat, or structured (N = 60). Compared with no AI, AI cut time by **22%** and cut NASA-TLX workload by **18.2** points.

A **verification-load index** explained part of the rise in stress and fatigue across tasks. The index combined failures, time to first compile, code churn, pauses, and context switches.

The authors recommend reporting verification load alongside outcomes and making work easier to check. Mental's [journal](glossary.md#journal) `Resume:` line and open attention items can record what still needs review. They do not measure fatigue.

## Switching in logs and surveys

[Sergeyuk, Huang, Karaeva, Serova, Golubev, and Ahmed (ICSE 2026)](https://arxiv.org/html/2601.10258v2) analyzed **151,904,543** IDE events from **800** developers. They collected the logs from October 2022 to October 2024.

AI users wrote more and deleted more. The researchers used IDE window activations as a measure of switching. Activations trended slightly **up** for AI users and slightly down for non-users. Of 62 survey respondents, **53.2%** reported no change in switching, **21%** a decrease, and **25.8%** an increase.

The logs did not measure the cost of returning to a task. Use `mental park --resume` to leave a [ready-to-resume plan](#why-a-ready-to-resume-plan-works) before a switch.

## Strain is a job-demand problem, not a character problem

[Feng, Afroz, and Sarma (ICSE-SEIS 2026)](https://doi.org/10.1145/3786581.3786934) surveyed **442** developers about generative AI adoption. Their model linked organizational pressure and heavier workloads to more burnout, and autonomy and learning resources to less burnout. A survey at one point in time cannot establish cause and effect.

The authors cite [Harness (2025)](https://www.harness.io/state-of-software-delivery), which surveyed 500 engineering leaders and practitioners. Harness reported that **67%** of developers spent more time debugging AI-generated code.

Mental aims to be a **job resource** by giving you a place to store open questions. It is not a wellness app and does not claim to prevent burnout.

## Why a ready-to-resume plan works

In four studies, [Leroy and Glomb (2018)](https://doi.org/10.1287/orsc.2017.1184) examined interruptions when people expected time pressure on returning to the first task. A brief **ready-to-resume plan** reduced attention residue from that task and helped preserve performance on the interrupting task.

You or your agent can use the `Resume:` line of [park](glossary.md#park) and [handoff](glossary.md#handoff) to write that plan.

## What Mental does not claim

- Not a claim that Mental was validated in those labs or surveys.
- Not a claim that AI always slows you down. Google's RCT found a speedup, and METR found a slowdown in a different setting.
- Not a diagnosis of fatigue. The studies measure different aspects of supervision, verification, switching, and unfinished work.
- Not a todo app. Mental stores a cue for your return, not a backlog.
- Not a productivity scoreboard. We refuse to turn [pulse](glossary.md#pulse) into analytics theater.

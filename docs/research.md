# The research Mental CLI is built on

Mental CLI exists because **agentic development is a continuity problem**, not a typing-speed problem. This page lists the studies behind that claim, so you can check each one yourself.

An AI coding agent is a program that reads your code, writes changes and runs commands for you, guided by your chat messages. Since late 2022, coding agents became the normal way many developers work. Git still records what changed. Chat still disappears at the end of each session.

The human is now the supervisor of one or several agents, across one or several repos. The human directs, verifies and corrects, then [hops](./why.md#hop "One stretch of work on a task, from start to the next stopping point.") to the next task. A hop can be a new agent, a Monday morning, or a second clone. People feel the hop as mental fry, decision exhaustion, and brain fatigue.

This page is the citation trail (2024–2026, peer-reviewed first). The README keeps the short version.

Mental CLI has not been run as a lab study. The claim is narrower and honest. The papers describe a tax that the speed studies never measured. Mental is the external cue that the hop needs. An external cue is a reminder that lives outside your head, such as a written line. Mental's cue has three parts:

- A [resume](./why.md#resume "The exact next step, written so the next chat can start on it at once.") line.
- The [decisions](./why.md#decision "A choice that limits later work, saved with the reason for it.") that git cannot see.
- The [residue](./why.md#residue "Loose ends that are not finished, such as a concern or a result nobody has checked.") still in the air.

Mental shares that cue with the next human or agent.

## The work shifted: you write less, you supervise more

[Vella and Blincoe (2026)](https://arxiv.org/abs/2605.23135) followed professional engineers for six months (158 → 95 matched). **82%** reported less time spent writing code. Effort moved toward **verification**, which means checking that the code is correct. The authors name the new category **supervisory engineering work**: directing AI, evaluating its output, and correcting it.

They also named the **productivity–experience paradox**. **84%** still said productivity improved, at both time points. But the share that reported a worse developer experience in at least one dimension nearly doubled (**14% → 27%**). Flow is the state of deep, unbroken focus, and it got worse. Cognitive load is how much your working memory must hold at once, and it got worse too. Feedback loops improved. Feeling faster and feeling fried can happen in the same week.

[Chen, Talwalkar, Brennan, and Neubig (2025)](https://arxiv.org/abs/2507.08149) ran the first controlled comparison of copilots and coding agents. A copilot suggests code while you type. A coding agent takes a whole task and works through it with more autonomy. Agents raised task correctness by about **35%** and cut user effort roughly in half, compared with copilots. Participants also reported lower cognitive load. They still wanted a better **understanding of agent outputs**. Autonomy does not remove the supervisor. It moves the bottleneck to one question: "did I actually understand what just landed?"

[Huang, Moreno Reyna, Lerner, Xia, and Hempel (2025)](https://arxiv.org/abs/2512.14012) observed professional developers who used agents in 2025. These developers do not "vibe", which means they do not accept AI output without reading it. They **control** design and implementation. They plan first, review or monitor every change, and reject what does not fit. The expensive artifact is the control surface, not the chat transcript. The control surface is the constraints, the next action, and what is still unverified.

Mental CLI stores that control surface. Git cannot.

## Speed is not the same as continuity

Early Copilot labs reported large speedups on narrow tasks. Later field evidence split.

A randomized controlled trial (RCT) puts people into groups by chance, so the tool is the only planned difference between the groups. [Paradis et al. (ICSE-SEIP 2025)](https://doi.org/10.1109/icse-seip66354.2025.00060) ran a Google RCT with 96 full-time engineers on a complex enterprise task. It estimated about **21%** shorter time on task with internal AI features. The confidence interval was wide, and the tooling was from summer 2024.

[Becker et al. / METR (2025)](https://arxiv.org/abs/2507.09089) ran an RCT with **16** experienced open-source developers on **246** real issues. They mostly used Cursor Pro with Claude 3.5/3.7 Sonnet (Feb–Jun 2025). The results:

- Before the study, developers forecast a **24%** speedup.
- After the study, they still believed they had been **20%** faster.
- Measured completion time was **19% longer**.
- The screen labels showed less time writing and searching, and more time **prompting, waiting, and reviewing**.
- Developers accepted **under 44%** of AI generations.
- About **9%** of time went to reviewing and cleaning AI output.

The gap between "felt faster" and "often was not" is the reconstruction and verification tax. Reconstruction is the work of rebuilding, in your head, where the task stood. Mental CLI does not make the model smarter. It stops the next session from paying the tax a second time.

[DORA 2025](https://dora.dev/dora-report-2025/) surveyed nearly 5,000 professionals. **90%** use AI at work, for a median of **two hours a day**. More than **80%** say it increased productivity. **30%** report little or no trust in AI-generated code. High adoption plus low trust is not a contradiction. It is a standing verification load. Verification load is the amount of checking that AI output leaves for a person to do.

## Verification load is the fatigue you can measure

[Fan, Liu, Pan, and Zhang (CHI 2026)](https://doi.org/10.1145/3772318.3791176) held the model fixed and changed only the interface (inline, chat, structured; N = 60). N is the number of participants. NASA-TLX is a standard questionnaire that scores how demanding a task felt. Compared with no AI, AI cut NASA-TLX workload by **18.2** points and time by **22%**.

A **verification-load index** still **partially mediated rising stress and fatigue across tasks**. "Partially mediated" means the index explained part of that rise. The index combined failures, time-to-first-compile, churn, pauses, and context switches. Help can hurt when the leftover work is checking.

Their design guidance is the product brief. Report verification load alongside outcomes. Package work so it is **verification-aware**, so the next person sees what still needs checking. Mental CLI's [journal](./why.md#journal "A dated Markdown file. Each hop adds one section with what changed and the next step.") `Resume:` line and open-loop list are that package for the *next* hop. An open loop is work that started but did not finish. These records are not a compile-failure metric. They are the human-readable remainder: what still needs eyes, what was decided, and what is still in the air.

## Switching got quieter, not cheaper

Context switching means moving your attention from one task or window to another. [Sergeyuk, Huang, Karaeva, Serova, Golubev, and Ahmed (ICSE 2026)](https://doi.org/10.1145/3744916.3787811) studied it at JetBrains and UC Irvine. They analyzed **151,904,543** IDE events from **800** developers. An IDE is the code editor app that a developer works in. The data covers Oct 2022–Oct 2024, from ChatGPT's public launch to mainstream in-IDE assistants.

AI users wrote more and deleted more. Window switching trended **up** for AI users and not for non-users. In the survey part of the study, **74%** of AI-assisted developers said switching had **not** increased.

The hop no longer feels like an interruption. It feels like using the tool. Telemetry is the data that the IDE records automatically, and it still looks like fragmentation. `mental park --resume` is the ready-to-resume plan for a hop you might not notice you took. The section [The intervention (ready-to-resume)](#the-intervention-ready-to-resume) explains that plan.

## Strain is a job-demand problem, not a character problem

[Feng, Afroz, and Sarma (ICSE-SEIS 2026)](https://doi.org/10.1145/3786581.3786934) surveyed **442** developers. They modeled burnout with the Job Demands–Resources lens. In this model, job demands such as workload raise strain, and job resources such as autonomy lower it. GenAI adoption heightens burnout **through elevated organizational pressure and workload**. Autonomy and learning resources reduce it.

The authors cite the same redistribution that others measured. Time saved on generation reappears as debugging, security review, and oversight. [Harness 2025](https://www.harness.io/state-of-software-delivery) reported **67%** spending more time debugging AI-generated code.

In that model, Mental CLI is a **job resource**. It is an external store for open loops, so your working memory does not have to hold the backlog. It is not a wellness app, and it does not claim to prevent burnout.

## The intervention (ready-to-resume)

The mechanism is older than agents. [Leroy and Glomb (2018)](https://doi.org/10.1287/orsc.2017.1184), *Organization Science*, studied a brief **ready-to-resume plan**. The plan says where you left off and what you will do when you return. Attention residue is the part of your attention that stays on the task you left. The plan reduced attention residue and improved performance on the interrupting task.

The `Resume:` line of Mental's [park](./why.md#park "Save your place when something interrupts you.") and [handoff](./why.md#handoff "A planned stop: write the journal entry, then show where things stand.") is that plan. The agent writes it. Today the hop is an agent session or a second repo, not a colleague who stops by your desk.

We do not lead the product story with 1998–2011 interruption studies. Those papers described how humans resumed work before agents existed. The hop they measured is real. The *source* of the hop changed.

## What this is not

- Not a claim that Mental CLI was validated in those labs or surveys.
- Not a claim that AI always slows you down. Google's RCT found a speedup, and METR found a slowdown in a different setting. The consistent finding is **redistribution**: generation gets cheaper, but verification and continuity do not.
- Not Baumeister-style "ego depletion" as a glucose effect. Ego depletion is the idea that self-control uses up a limited supply of energy. That literature did not replicate cleanly. The fatigue that developers describe is real. The mechanisms we cite are **supervisory load**, **verification load**, **stealth context switching**, and **unfinished-work residue**.
- Not a todo app. Notes without a prospective cue fail. A prospective cue is a reminder that appears at the moment you need to act. Mental CLI stores the cue, not a backlog.
- Not a productivity scoreboard. We refuse to turn the [pulse](./why.md#pulse "One short row per project, so you see all your repos at once.") into analytics theater.

## Map to the product (what already ships)

Each row pairs a research finding with the Mental CLI feature that answers it.

| Finding | Mental CLI |
| --- | --- |
| Supervisory engineering / control surface (Vella, Huang) | `mental decide`, `--against PLAN.md`, journal body = only what git cannot explain |
| Session boundary = the new interruption (DORA 2h/day with AI; chat gone next session) | `mental` / `heartbeat --json`: one resume line, last outcome, git, residue, unsettled decisions |
| Ready-to-resume plan (Leroy & Glomb) | `park --resume` (mid-hop) and `handoff --resume` (planned close) |
| Verification remainder (Fan; METR review time) | `kind: verify` → [heartbeat](./why.md#heartbeat "A quick read of where this repo stands: next step, last outcome, git, open items.") [**Needs eyes**](./why.md#needs-eyes-in-the-air-later "Heartbeat groups: items a person must check, other open items, and items saved for later.") (cap 7, verify items first). Resolve the item when someone reviews it. |
| Deferred thread ("come back to this") | `attention --status later` → heartbeat **Later**. Not a [note](./why.md#note "A hard-to-find fact about the repo that saves a future investigation."). |
| Stealth switching (Sergeyuk et al.) | Agents `park` at a hop. The terminal heartbeat shows **Hops** = parks today (`hopsToday`). Not a scoreboard. |
| Several repos, several agents (orchestration load) | `pulse`: compact rows. `--via` names the [host](./why.md#host "The app that runs your AI coding agent, such as Claude Code or Cursor."). Re-run heartbeat if another agent may have written. |
| Control, don't vibe (Huang) | **Settled** = the newest decided titles on the heartbeat (cap 7, titles only) |
| Job resource vs demand dump (Feng) | [Fail open](./why.md#fail-open "If Mental is missing or breaks, your coding work still continues."). Never auto-journal every turn. Hooks are off by default. |

`mental why` ships. It lists decisions and hops anchored to a path, a commit, or `path:line`. It also reads `Mental-Decision` trailers, which are tagged lines at the end of a commit message. Trail: [issue #5](https://github.com/afaraha8403/mental/issues/5).

Citations stay on this page so the README can stay a landing page.

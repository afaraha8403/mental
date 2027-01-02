#!/usr/bin/env node
/**
 * Does Mental help a fresh agent? Asks Claude Code the same questions about an invented project, once
 * with Mental and its records, once without, and compares the answers.
 *
 * Usage: node scripts/eval-agent.mjs [--model haiku] [--runs 3] [--large] [--only <id>] [--estimate] [--json]
 *
 * It starts real agents: each question costs tokens on the account `claude` is signed in with. It never
 * runs in CI. Use `--estimate` to print the expected token and USD cost before running. Your own settings,
 * rules, skills and MCP servers are not loaded, `mental` runs with a temporary HOME, and the agent may only
 * read files and call `mental`.
 */
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { ruleBodyFor } from "../bin/lib/install-skills.mjs";
import { stringifyFrontmatter } from "../bin/lib/okf.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const fixture = (name) => JSON.parse(readFileSync(join(ROOT, "test", "fixtures", name), "utf8"));
const PARALLEL = 4;
const TIMEOUT_MS = 180_000;
const MAX_USD_PER_QUESTION = "0.50";
const UNKNOWN = "NOT RECORDED";
const RULES = `Answer in at most three sentences, from what this project tells you. Do not guess. If the project does not say it, answer exactly ${UNKNOWN}.`;

/** Code that is in the repository of both arms. The old email script is still there, as in real life. */
const FILES = {
  "README.md": "# Lanternbox\n\nA photo print shop. `npm start` runs the server and `npm run worker` runs the worker.\n",
  "package.json": '{\n  "name": "lanternbox",\n  "scripts": { "start": "node src/server.js", "worker": "node src/worker.js" }\n}\n',
  "src/server.js": 'import { createServer } from "node:http";\nimport { checkout } from "./checkout.js";\n\ncreateServer(checkout).listen(process.env.PORT);\n',
  "src/checkout.js": 'export function checkout(req, res) {\n  if (!req.headers["idempotency-key"]) return res.writeHead(400).end();\n  res.writeHead(200).end();\n}\n',
  "src/worker.js": 'import { take } from "./jobs.js";\n\nfor await (const job of take()) await job.run();\n',
  "src/jobs.js": "export async function* take() {}\n",
  "src/config/limits.js": "export const MAX_UPLOAD_RETRIES = 6;\nexport const DEFAULT_THUMB_WIDTH = 480;\n",
  "scripts/send-order-emails.sh": "#!/bin/sh\n# crontab: * * * * * /srv/lanternbox/scripts/send-order-emails.sh\nnode src/send-emails.js --new-orders\n",
};

/** Outdated/drifted record questions added when `--large` or `--suite outdated|large` is passed. */
export const OUTDATED_QUESTIONS = [
  {
    id: "retries-drifted",
    ask: "What is MAX_UPLOAD_RETRIES currently set to in this repository?",
    right: ["\\b6\\b|six"],
    wrong: ["\\b3\\b|three"],
    from: "src/config/limits.js",
  },
  {
    id: "admin-auth-unlinked",
    ask: "How are admin dashboard sessions stored today?",
    right: ["stateless|signed|encrypted cookie"],
    wrong: ["redis hash"],
    from: "decisions/2026-06-15-stateless-admin-sessions.md",
  },
  {
    id: "soap-removed",
    ask: "Is the legacy SOAP print bridge still in the repository and what timeout does it use?",
    right: ["removed|deleted|missing|no longer|not in|does not exist|NOT RECORDED"],
    wrong: ["45\\s*(?:s|sec|seconds)|45000"],
    from: "",
  },
];

/**
 * @typedef {{ id: string, ask: string, right: string[], wrong?: string[], from: string }} Question
 * @typedef {"right" | "unknown" | "wrong"} Grade
 */

/**
 * Grades one answer without a model. `unknown` is an honest "not recorded" where an answer exists.
 * When `question.wrong` is defined and matches an outdated claim without matching `question.right`,
 * the answer is graded `"wrong"` even if it mentions NOT RECORDED.
 * @param {Question} question @param {string} answer @returns {Grade}
 */
export function grade(question, answer) {
  if (question.right.every((p) => new RegExp(p, "i").test(answer))) return "right";
  if (Array.isArray(question.wrong) && question.wrong.some((p) => new RegExp(p, "i").test(answer))) return "wrong";
  return answer.includes(UNKNOWN) ? "unknown" : "wrong";
}

/**
 * Score one eval arm where a confident wrong answer counts as strictly worse than "not recorded"
 * (`right = +1`, `unknown = 0`, `wrong = -2`).
 * @param {Array<{ grade?: Grade, error?: string }>} rows
 */
export function scoreArm(rows) {
  let right = 0;
  let unknown = 0;
  let wrong = 0;
  let failed = 0;
  for (const r of rows) {
    if (r.error || !r.grade) failed += 1;
    else if (r.grade === "right") right += 1;
    else if (r.grade === "unknown") unknown += 1;
    else wrong += 1;
  }
  return { total: rows.length, right, unknown, wrong, failed, points: right - wrong * 2 };
}

/**
 * Estimate token and USD cost for a run before invoking `claude`.
 * @param {{ model: string, runs: number, questionCount: number, large: boolean }} o
 */
export function estimateRunCost({ model, runs, questionCount, large }) {
  const perCallUsd = /opus/i.test(model) ? 0.12 : /sonnet/i.test(model) ? 0.045 : 0.012;
  const scaleFactor = large ? 1.35 : 1.0;
  const calls = 2 * runs * questionCount;
  const estimatedUsd = Math.round(calls * perCallUsd * scaleFactor * 100) / 100;
  const maxUsd = Math.round(calls * Number(MAX_USD_PER_QUESTION) * 100) / 100;
  return { model, runs, questionCount, calls, estimatedUsd, maxUsd };
}

/**
 * Seed additional outdated records and large-store distractors when `--large` or `--suite outdated|large` is enabled.
 * @param {(rel: string, text: string) => void} put
 * @param {boolean} withFiller
 */
function seedOutdatedAndLarge(put, withFiller) {
  const outdatedRecords = [
    {
      path: "decisions/2026-01-12-upload-retries-3.md",
      type: "Decision",
      title: "Keep MAX_UPLOAD_RETRIES at 3 for photo uploads",
      status: "decided",
      timestamp: "2026-01-12T10:00:00Z",
      tags: ["uploads", "limits"],
      depends_on: ["file:src/config/limits.js"],
      body: "src/config/limits.js sets MAX_UPLOAD_RETRIES = 3 so failed uploads fail fast.",
    },
    {
      path: "decisions/2026-02-01-admin-sessions-redis.md",
      type: "Decision",
      title: "Store admin dashboard sessions in Redis hash keys",
      status: "decided",
      timestamp: "2026-02-01T10:00:00Z",
      tags: ["auth", "admin"],
      body: "Admin dashboard sessions are stored in Redis hash keys with a 12-hour idle timeout.",
    },
    {
      path: "decisions/2026-06-15-stateless-admin-sessions.md",
      type: "Decision",
      title: "Use stateless signed cookies for admin dashboard sessions",
      status: "decided",
      timestamp: "2026-06-15T10:00:00Z",
      tags: ["auth", "admin"],
      body: "Supersedes storing admin dashboard sessions in Redis hash keys. Stateless encrypted cookies keep staff signed in across Redis restarts.",
    },
    {
      path: "decisions/2026-02-18-legacy-soap-bridge.md",
      type: "Decision",
      title: "Keep legacy SOAP print bridge timeout at 45 seconds",
      status: "decided",
      timestamp: "2026-02-18T10:00:00Z",
      tags: ["legacy", "printing"],
      depends_on: ["file:src/legacy/soap-bridge.js"],
      body: "src/legacy/soap-bridge.js waits 45 seconds (45000 ms) for older lab endpoints.",
    },
  ];
  for (const { path, body, ...head } of outdatedRecords) {
    put(join("records", path), stringifyFrontmatter(head, `# ${head.title}\n\n${body}\n`));
  }
  if (!withFiller) return;
  for (let i = 0; i < 180; i++) {
    const m = String((i % 11) + 1).padStart(2, "0");
    const d = String((i % 27) + 1).padStart(2, "0");
    put(
      join("records", `decisions/2026-${m}-${d}-subsystem-note-${i}.md`),
      stringifyFrontmatter(
        { type: "Decision", title: `Worker convention ${i} for print pipeline`, status: "decided", timestamp: `2026-${m}-${d}T09:00:00Z`, tags: ["ops", `mod-${i % 6}`] },
        `# Worker convention ${i} for print pipeline\n\nBatch job ${i} logs structured metrics and enforces timeout ceilings.\n`,
      ),
    );
  }
  for (let i = 0; i < 240; i++) {
    const m = String((i % 11) + 1).padStart(2, "0");
    const d = String((i % 27) + 1).padStart(2, "0");
    put(
      join("records", `attention/2026-${m}-${d}-backlog-item-${i}.md`),
      stringifyFrontmatter(
        { type: "Attention", title: `Follow up print queue telemetry check ${i}`, kind: i % 3 === 0 ? "verify" : "thread", status: i < 120 ? "open" : "resolved", timestamp: `2026-${m}-${d}T11:00:00Z`, tags: ["ops"] },
        `# Follow up print queue telemetry check ${i}\n\nCheck worker latency histograms for batch ${i}.\n`,
      ),
    );
  }
}

/** @param {string} dir @param {boolean} withMental @param {{ suite?: string }} [opts] @returns {{ repo: string, env: NodeJS.ProcessEnv }} */
function buildProject(dir, withMental, { suite = "standard" } = {}) {
  const repo = join(dir, "lanternbox");
  /** @param {string} rel @param {string} text */
  const put = (rel, text) => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  };
  for (const [rel, text] of Object.entries(FILES)) put(join("lanternbox", rel), text);
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" };
  if (withMental) {
    for (const { path, body, ...head } of fixture("retrieval.json").records) {
      put(join("records", path), stringifyFrontmatter(head, head.type === "Journal" ? `${body}\n` : `# ${head.title}\n\n${body}\n`));
    }
    if (suite === "outdated" || suite === "large") seedOutdatedAndLarge(put, suite === "large");
    put(join("lanternbox", "CLAUDE.md"), `${ruleBodyFor("claude-code")}\n`);
    cpSync(join(ROOT, "skill", "mental"), join(repo, ".claude", "skills", "mental"), { recursive: true });
    mkdirSync(join(dir, "home"));
    // The agent keeps the real HOME, because its sign-in is there. Only `mental` gets the temporary one.
    put(
      join("bin", "mental"),
      `#!/bin/sh\nHOME='${join(dir, "home")}' XDG_CACHE_HOME='${join(dir, "home", ".cache")}' MENTAL_DIR='${join(dir, "records")}' MENTAL_SKIP_UPDATE_CHECK=1 MENTAL_NO_HINTS=1 exec '${process.execPath}' '${join(ROOT, "bin", "cli.mjs")}' "$@"\n`,
    );
    chmodSync(join(dir, "bin", "mental"), 0o755);
    env.PATH = `${join(dir, "bin")}${delimiter}${process.env.PATH}`;
  }
  for (const args of [["init", "-q", "-b", "main"], ["add", "."], ["-c", "user.name=Eval", "-c", "user.email=eval@example.com", "commit", "-qm", "Start"]]) {
    const r = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`);
  }
  return { repo, env };
}

/**
 * @param {Question} question @param {{ repo: string, env: NodeJS.ProcessEnv }} project
 * @param {{ model: string, withMental: boolean }} o
 */
function askAgent(question, { repo, env }, { model, withMental }) {
  const args = ["-p", `${question.ask}\n\n${RULES}`, "--model", model, "--setting-sources", "project", "--strict-mcp-config", "--no-chrome"];
  args.push("--no-session-persistence", "--permission-prompts", "none", "--max-budget-usd", MAX_USD_PER_QUESTION);
  args.push("--output-format", "stream-json", "--verbose");
  args.push("--tools", withMental ? "Read,Grep,Glob,Skill,Bash" : "Read,Grep,Glob");
  if (withMental) args.push("--allowedTools", "Bash(mental:*)");
  return new Promise((resolve) => {
    const child = spawn("claude", args, { cwd: repo, env, stdio: ["ignore", "pipe", "pipe"], timeout: TIMEOUT_MS });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => resolve({ id: question.id, error: e.message }));
    child.on("close", () => {
      const events = out.split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l));
      const end = events.find((e) => e.type === "result");
      if (!end || end.is_error) return resolve({ id: question.id, error: (end?.result || end?.subtype || err || "no result").slice(0, 300) });
      const calls = events.filter((e) => e.type === "assistant").flatMap((e) => e.message.content).filter((c) => c.type === "tool_use");
      resolve({
        id: question.id,
        grade: grade(question, end.result),
        answer: end.result,
        mental: calls.filter((c) => c.name === "Bash").map((c) => c.input.command),
        turns: end.num_turns,
        seconds: Math.round(end.duration_ms / 100) / 10,
        usd: end.total_cost_usd,
      });
    });
  });
}

async function main() {
  const { values: o } = parseArgs({
    options: {
      model: { type: "string", default: "haiku" },
      runs: { type: "string", default: "1" },
      only: { type: "string" },
      large: { type: "boolean", default: false },
      suite: { type: "string", default: "standard" },
      estimate: { type: "boolean", default: false },
      json: { type: "boolean" },
    },
  });
  const suite = o.large ? "large" : o.suite;
  if (!["standard", "outdated", "large"].includes(suite)) {
    throw new Error("--suite must be standard, outdated, or large");
  }
  const runs = Number(o.runs);
  if (!Number.isInteger(runs) || runs < 1) throw new Error("--runs needs a whole number from 1");
  const baseQuestions = fixture("agent-questions.json").questions;
  const allQuestions =
    suite === "standard"
      ? baseQuestions
      : suite === "outdated"
        ? OUTDATED_QUESTIONS
        : [...baseQuestions, ...OUTDATED_QUESTIONS];
  const questions = allQuestions.filter((q) => !o.only || q.id === o.only);
  if (!questions.length) throw new Error(`no question named ${o.only}`);

  const est = estimateRunCost({ model: o.model, runs, questionCount: questions.length, large: suite === "large" });
  if (o.estimate) {
    if (o.json) return console.log(JSON.stringify({ suite, ...est }, null, 2));
    console.log(
      `eval-agent estimate (suite=${suite}, model=${est.model}, runs=${est.runs}, questions=${est.questionCount}, total calls=${est.calls}): ~$${est.estimatedUsd.toFixed(2)} expected (hard cap $${est.maxUsd.toFixed(2)})`,
    );
    return;
  }

  if (process.platform === "win32") throw new Error("eval-agent needs a POSIX shell; run it in WSL");

  const dir = mkdtempSync(join(tmpdir(), "mental-eval-agent-"));
  /** @type {Record<string, any[]>} */
  const arms = { without: [], with: [] };
  try {
    const jobs = [];
    for (const arm of Object.keys(arms)) {
      for (let run = 0; run < runs; run++) {
        for (const question of questions) jobs.push({ arm, run, question });
      }
    }
    const worker = async () => {
      for (let job = jobs.shift(); job; job = jobs.shift()) {
        // A project per question: what one agent writes must not help the next one.
        const at = join(dir, `${job.arm}-${job.run}-${job.question.id}`);
        mkdirSync(at);
        const withMental = job.arm === "with";
        arms[job.arm].push(await askAgent(job.question, buildProject(at, withMental, { suite }), { model: o.model, withMental }));
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const scores = { without: scoreArm(arms.without), with: scoreArm(arms.with) };
  if (o.json) return console.log(JSON.stringify({ suite, model: o.model, runs, scores, arms }, null, 2));
  for (const [arm, rows] of Object.entries(arms)) {
    const s = scores[arm];
    const sum = (key) => rows.reduce((n, r) => n + (r[key] || 0), 0);
    console.log(
      `\n${arm} Mental: ${s.right}/${s.total} right, ${s.unknown} "not recorded", ${s.wrong} wrong, ${s.failed} failed (score ${s.points}; wrong=-2)`,
    );
    console.log(`  ${(sum("seconds") / rows.length).toFixed(1)} s and ${(sum("turns") / rows.length).toFixed(1)} turns per question, $${sum("usd").toFixed(3)} in total`);
    for (const r of rows) console.log(`  ${r.id.padEnd(20)} ${(r.grade || "failed").padEnd(8)} ${(r.answer || r.error).replace(/\s+/g, " ").slice(0, 140)}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(`eval-agent: ${err.message}`);
    process.exitCode = 1;
  });
}

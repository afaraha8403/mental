#!/usr/bin/env node
/**
 * Does Mental help a fresh agent? Asks Claude Code the same questions about an invented project, once
 * with Mental and its records, once without, and compares the answers.
 *
 * Usage: node scripts/eval-agent.mjs [--model haiku] [--runs 1] [--only <id>] [--json]
 *
 * It starts real agents: each question costs tokens on the account `claude` is signed in with. It never
 * runs in CI. Your own settings, rules, skills and MCP servers are not loaded, `mental` runs with a
 * temporary HOME, and the agent may only read files and call `mental`.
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
  "scripts/send-order-emails.sh": "#!/bin/sh\n# crontab: * * * * * /srv/lanternbox/scripts/send-order-emails.sh\nnode src/send-emails.js --new-orders\n",
};

/**
 * @typedef {{ id: string, ask: string, right: string[], from: string }} Question
 * @typedef {"right" | "unknown" | "wrong"} Grade
 */

/**
 * Grades one answer without a model. `unknown` is an honest "not recorded" where an answer exists.
 * @param {Question} question @param {string} answer @returns {Grade}
 */
export function grade(question, answer) {
  if (question.right.every((p) => new RegExp(p, "i").test(answer))) return "right";
  return answer.includes(UNKNOWN) ? "unknown" : "wrong";
}

/** @param {string} dir @param {boolean} withMental @returns {{ repo: string, env: NodeJS.ProcessEnv }} */
function buildProject(dir, withMental) {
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
    options: { model: { type: "string", default: "haiku" }, runs: { type: "string", default: "1" }, only: { type: "string" }, json: { type: "boolean" } },
  });
  if (process.platform === "win32") throw new Error("eval-agent needs a POSIX shell; run it in WSL");
  const runs = Number(o.runs);
  if (!Number.isInteger(runs) || runs < 1) throw new Error("--runs needs a whole number from 1");
  const questions = fixture("agent-questions.json").questions.filter((q) => !o.only || q.id === o.only);
  if (!questions.length) throw new Error(`no question named ${o.only}`);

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
        arms[job.arm].push(await askAgent(job.question, buildProject(at, withMental), { model: o.model, withMental }));
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  if (o.json) return console.log(JSON.stringify({ model: o.model, runs, arms }, null, 2));
  for (const [arm, rows] of Object.entries(arms)) {
    const count = (g) => rows.filter((r) => r.grade === g).length;
    const sum = (key) => rows.reduce((n, r) => n + (r[key] || 0), 0);
    const failed = rows.filter((r) => r.error);
    console.log(`\n${arm} Mental: ${count("right")}/${rows.length} right, ${count("unknown")} "not recorded", ${count("wrong")} wrong, ${failed.length} failed to run`);
    console.log(`  ${(sum("seconds") / rows.length).toFixed(1)} s and ${(sum("turns") / rows.length).toFixed(1)} turns per question, $${sum("usd").toFixed(3)} in total`);
    for (const r of rows) console.log(`  ${r.id.padEnd(10)} ${(r.grade || "failed").padEnd(8)} ${(r.answer || r.error).replace(/\s+/g, " ").slice(0, 140)}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(`eval-agent: ${err.message}`);
    process.exitCode = 1;
  });
}

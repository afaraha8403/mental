#!/usr/bin/env node
/**
 * Fills the usage and flags of every command in `docs/cli/*.md` from the command catalog, so they cannot drift.
 * People write the text around a block. The block is everything between `<!-- cli:NAME -->` and `<!-- /cli -->`.
 *
 *   node scripts/cli-docs.mjs            rewrite the blocks
 *   node scripts/cli-docs.mjs --check    exit 1 when a block is out of date, or a command has no block
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { schemaDump } from "../bin/lib/catalog.mjs";

const DIR = new URL("../docs/cli/", import.meta.url);
const BLOCK = /<!-- cli:([a-z-]+) -->[\s\S]*?<!-- \/cli -->/g;

// Without code marks, the site turns the two hyphens of a flag into a dash.
const cell = (text) => text.replace(/\|/g, "\\|").replace(/</g, "&lt;").replace(/(?<![`\w-])--[a-z][\w-]*/g, "`$&`");

function flagName(flag) {
  if (flag.takesValue === false) return `--${flag.name}`;
  return flag.takesValue === "optional" ? `--${flag.name} [value]` : `--${flag.name} <value>`;
}

function flagSummary(flag) {
  const listed = flag.enum?.every((value) => flag.summary?.includes(value));
  const values = flag.enum && !listed && `One of ${flag.enum.map((value) => `\`${value}\``).join(", ")}.`;
  const summary = flag.summary && cell(/[.!?]$/.test(flag.summary) || !values ? flag.summary : `${flag.summary}.`);
  return [flag.required && "Required.", summary, values].filter(Boolean).join(" ");
}

/**
 * The generated part of one command: how to call it, and its flags.
 *
 * @param {{ name: string, usage: string, flags: object[], effects: string }} command
 */
export function commandBlock(command) {
  const lines = ["```text", ...command.usage.split(/\s+\|\s+(?=mental )/), "```", ""];
  if (command.flags.length) {
    lines.push("| Flag | What it does |", "| --- | --- |");
    for (const flag of command.flags) {
      lines.push(`| \`${flagName(flag)}\` | ${flagSummary(flag)} |`);
    }
    lines.push("");
  }
  return `<!-- cli:${command.name} -->\n${lines.join("\n")}<!-- /cli -->`;
}

/**
 * Reads the reference pages and compares their blocks with the catalog.
 *
 * @returns {{ files: { url: URL, name: string, now: string, next: string }[], problems: string[] }}
 */
export function cliDocs() {
  const commands = new Map(schemaDump().commands.map((command) => [command.name, command]));
  const seen = new Set();
  const problems = [];
  const files = readdirSync(DIR)
    .filter((name) => name.endsWith(".md"))
    .map((name) => {
      const url = new URL(name, DIR);
      const now = readFileSync(url, "utf8").replace(/\r\n/g, "\n");
      const next = now.replace(BLOCK, (block, command) => {
        if (seen.has(command)) problems.push(`docs/cli/${name}: a second block for ${command}`);
        seen.add(command);
        if (commands.has(command)) return commandBlock(commands.get(command));
        problems.push(`docs/cli/${name}: there is no command ${command}`);
        return block;
      });
      return { url, name, now, next };
    });
  for (const { name } of commands.values()) if (!seen.has(name)) problems.push(`docs/cli: no block for the command ${name}`);
  return { files, problems };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { files, problems } = cliDocs();
  const old = files.filter(({ now, next }) => now !== next);
  if (process.argv.includes("--check")) problems.push(...old.map(({ name }) => `docs/cli/${name}: run node scripts/cli-docs.mjs`));
  else for (const { url, next } of old) writeFileSync(url, next);
  for (const problem of problems) console.error(problem);
  process.exitCode = problems.length ? 1 : 0;
}

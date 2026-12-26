#!/usr/bin/env node
/**
 * Checks that the public docs are true to the repository: every page has a place in the sidebar, every link and
 * anchor exists, every picture has a text, and every `mental …` command and flag in them is a real one.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { schemaDump } from "../bin/lib/catalog.mjs";
import { cliDocs } from "./cli-docs.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DOCS = join(ROOT, "docs");
const FENCE = /^( *)(```+|~~~+)([\w-]*)[^\n]*\n([\s\S]*?)^\1\2 *$/gm;

/** The anchor GitHub and the site give to a heading. */
const slug = (heading) =>
  heading
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[`*]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/ /g, "-");

function anchors(text) {
  const seen = new Map();
  return new Set(
    [...text.replace(FENCE, "").matchAll(/^#{1,6} +(.+?) *$/gm)].map(([, heading]) => {
      const id = slug(heading);
      const count = seen.get(id) ?? 0;
      seen.set(id, count + 1);
      return count ? `${id}-${count}` : id;
    }),
  );
}

const commands = new Map(schemaDump().commands.map((command) => [command.name, command]));
const globals = schemaDump().globals.map((flag) => flag.name);

/** @returns {string | null} What is wrong with a `mental …` command line. */
function wrongCommand(line) {
  const words = line.replace(/"[^"]*"|'[^']*'/g, "x").trim().split(/\s+/).slice(1);
  const name = words.find((word) => !word.startsWith("-"));
  // `mental <command>`, `mental …` and a plain `mental` are ways to talk about the CLI.
  if (!name || /^[<[….|(]/.test(name)) return null;
  const command = commands.get(name);
  if (!command) return `there is no command "${name}"`;
  const flags = new Set([...globals, ...command.flags.map((flag) => flag.name)]);
  const wrong = words.map((word) => /^--([a-z][a-z-]*)/.exec(word)?.[1]).find((flag) => flag && !flags.has(flag));
  return wrong ? `${name} has no flag --${wrong}` : null;
}

/** Checks the docs and returns one line for each problem. */
export function checkDocs() {
  const { files: blocks, problems } = cliDocs();
  for (const { name, now, next } of blocks) if (now !== next) problems.push(`docs/cli/${name}: run node scripts/cli-docs.mjs`);

  const files = readdirSync(DOCS, { recursive: true }).filter((file) => file.endsWith(".md"));
  const texts = new Map(files.map((file) => [join(DOCS, file), readFileSync(join(DOCS, file), "utf8").replace(/\r\n/g, "\n")]));
  const known = new Map([...texts].map(([path, text]) => [path, anchors(text)]));

  const nav = readFileSync(join(ROOT, "website/src/site.ts"), "utf8").matchAll(/\bid: '([\w/-]+)'/g);
  const pages = new Set([...nav].map(([, id]) => id));
  const ids = new Set(files.map((file) => file.replace(/\\/g, "/").replace(/\.md$/, "").toLowerCase()));
  for (const id of ids) if (!pages.has(id)) problems.push(`docs/${id}.md is not in DOC_GROUPS of website/src/site.ts`);
  for (const id of pages) if (!ids.has(id)) problems.push(`website/src/site.ts lists ${id}, but docs/${id}.md is missing`);

  for (const [path, text] of texts) {
    const at = (index) => `${relative(ROOT, path).replace(/\\/g, "/")}:${text.slice(0, index).split("\n").length}`;
    const prose = text.replace(FENCE, (block) => block.replace(/[^\n]/g, " "));

    if ((prose.match(/^# /gm) ?? []).length !== 1) problems.push(`${at(0)}: a page needs exactly one # heading`);

    for (const link of prose.matchAll(/(!?)\[((?:[^\]\\]|\\.)*)\]\(<?([^)\s>]+)/g)) {
      const [, image, label, url] = link;
      if (image && !label.trim()) problems.push(`${at(link.index)}: picture without alt text`);
      if (/^https:\/\/getmental\.dev\/docs/.test(url)) problems.push(`${at(link.index)}: link to the file, not to ${url}`);
      if (/^[a-z][a-z0-9+.-]*:/i.test(url)) continue;
      const [file, hash] = url.split("#");
      const target = file ? resolve(dirname(path), file) : path;
      if (!existsSync(target)) problems.push(`${at(link.index)}: ${url} does not exist`);
      else if (hash && known.has(target) && !known.get(target).has(hash)) problems.push(`${at(link.index)}: no heading for ${url}`);
      if (image && url.includes("-light.") && !existsSync(target.replace("-light.", "-dark."))) problems.push(`${at(link.index)}: ${url} has no dark version`);
    }

    for (const block of text.matchAll(FENCE)) {
      const [, , , language, body] = block;
      if (!language) problems.push(`${at(block.index)}: code block without a language`);
      if (language === "mermaid" && !(/^\s*accTitle:/m.test(body) && /^\s*accDescr:/m.test(body))) problems.push(`${at(block.index)}: diagram without accTitle and accDescr`);
      if (!["bash", "sh", "powershell"].includes(language)) continue;
      for (const line of body.split("\n")) {
        for (const part of line.replace(/(^|\s)#.*$/, "").split(/&&|\|\||;|\|(?!\w)/)) {
          const wrong = /^\s*(?:[A-Z_]+=\S+ )*mental(\s|$)/.test(part) && wrongCommand(part.replace(/^\s*(?:[A-Z_]+=\S+ )*/, ""));
          if (wrong) problems.push(`${at(block.index)}: ${wrong} (${line.trim()})`);
        }
      }
    }
    for (const code of prose.matchAll(/`(mental [^`]+)`/g)) {
      const wrong = wrongCommand(code[1]);
      if (wrong) problems.push(`${at(code.index)}: ${wrong} (${code[1]})`);
    }
  }
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = checkDocs();
  for (const problem of problems) console.error(problem);
  console.error(problems.length ? `${problems.length} problems` : "docs: ok");
  process.exitCode = problems.length ? 1 : 0;
}

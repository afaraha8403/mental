/**
 * Preload for a child process (`node --import`): counts what a Mental command does to the disk and
 * how many processes it starts, and writes the counts to `MENTAL_TEST_IO_OUT` on exit.
 * `MENTAL_TEST_NOW` sets the clock, so a test can cross midnight or let files settle without waiting.
 */
import fs from "node:fs";
import cp from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { DatabaseSync } from "node:sqlite";

const now = Number(process.env.MENTAL_TEST_NOW || 0);
if (now) {
  const RealDate = Date;
  const shift = now - RealDate.now();
  globalThis.Date = class extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(RealDate.now() + shift);
      else super(...args);
    }
    static now() {
      return RealDate.now() + shift;
    }
  };
}

const counts = { md: [], stats: 0, git: [], spawns: 0, locks: 0, writes: [], rebuilds: 0 };
const nameOf = (p) => String(p).replace(/\\/g, "/");

const { readFileSync, statSync, openSync, writeFileSync, renameSync } = fs;
fs.readFileSync = (p, ...rest) => {
  if (typeof p === "string" && p.endsWith(".md") && nameOf(p).includes("/.mental/projects/")) counts.md.push(nameOf(p).split("/.mental/projects/")[1].split("/").slice(1).join("/"));
  return readFileSync(p, ...rest);
};
fs.statSync = (...args) => {
  counts.stats += 1;
  return statSync(...args);
};
fs.openSync = (p, ...rest) => {
  if (String(p).endsWith(".lock")) counts.locks += 1;
  return openSync(p, ...rest);
};
fs.writeFileSync = (p, ...rest) => {
  if (typeof p === "string" && !p.endsWith(".tmp")) counts.writes.push(nameOf(p));
  return writeFileSync(p, ...rest);
};
fs.renameSync = (from, to) => {
  counts.writes.push(nameOf(to));
  return renameSync(from, to);
};
const { spawnSync } = cp;
cp.spawnSync = (command, args, ...rest) => {
  counts.spawns += 1;
  if (command === "git") counts.git.push(args.filter((a, i) => a !== "-C" && args[i - 1] !== "-C").join(" "));
  return spawnSync(command, args, ...rest);
};
const { exec } = DatabaseSync.prototype;
DatabaseSync.prototype.exec = function (sql) {
  if (/BEGIN IMMEDIATE/i.test(sql)) counts.rebuilds += 1;
  return exec.call(this, sql);
};
syncBuiltinESMExports();

process.on("exit", () => {
  if (process.env.MENTAL_TEST_IO_OUT) writeFileSync(process.env.MENTAL_TEST_IO_OUT, JSON.stringify(counts));
});

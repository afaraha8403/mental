/**
 * The Mental Pro log on this computer: one JSON line for each request and each sync. It is what
 * `mental pro report` prints when something fails. It never leaves the computer by itself, and it holds no token, no
 * request body and no query.
 */
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { cacheMentalDir } from "./watermark.mjs";

/** The log starts a new file at this size and keeps one older file. */
const MAX_LOG_BYTES = 1024 * 1024;

/** Path of the log. @param {string} home @param {NodeJS.ProcessEnv} env */
export const proLogPath = (home, env) => join(cacheMentalDir(home, env), "pro-log.jsonl");

/** Shows the home folder as `~`: its name is often the name of a person. On Windows a stack holds it with `/` too. */
const hideHome = (home, json) => json.replaceAll(JSON.stringify(home).slice(1, -1), "~").replaceAll(home.replaceAll("\\", "/"), "~");

/**
 * Makes the function that writes log lines for one command. It never throws: a full disk must not
 * fail a sync.
 * @param {string} home @param {NodeJS.ProcessEnv} env @param {string} command
 * @returns {(entry: Record<string, unknown>) => void}
 */
export function proLog(home, env, command) {
  return (entry) => {
    try {
      const file = proLogPath(home, env);
      mkdirSync(dirname(file), { recursive: true });
      try {
        if (statSync(file).size > MAX_LOG_BYTES) renameSync(file, `${file}.old`);
      } catch {
        // no log yet, or another run just started a new one
      }
      const line = JSON.stringify({ at: new Date().toISOString(), pid: process.pid, command, ...entry });
      appendFileSync(file, `${hideHome(home, line)}\n`, { mode: 0o600 });
    } catch {
      // the log is a convenience
    }
  };
}

/**
 * The newest log entries, oldest first. A line that was cut off is left out.
 * @param {string} home @param {NodeJS.ProcessEnv} env @param {number} count
 * @returns {Array<Record<string, any>>}
 */
export function readProLog(home, env, count) {
  const entries = [];
  for (const file of [`${proLogPath(home, env)}.old`, proLogPath(home, env)]) {
    try {
      for (const line of readFileSync(file, "utf8").split("\n").slice(-count - 1)) {
        try {
          entries.push(JSON.parse(line));
        } catch {
          // cut off, or the empty end
        }
      }
    } catch {
      // no such file yet
    }
  }
  return entries.slice(-count);
}

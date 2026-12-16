/**
 * The version of Mental CLI that the site shows.
 *
 * The site shows the latest release on npm, so a release needs no site edit.
 * When the npm registry cannot be reached, the site falls back to the repo root
 * `package.json` and prints a warning, so a registry outage never blocks a deploy.
 */
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const REGISTRY_URL = 'https://registry.npmjs.org/@balacode%2fmental/latest';

/** The version in the repo root `package.json`. */
export function packageVersion() {
  const file = fileURLToPath(new URL('../../package.json', import.meta.url));
  return JSON.parse(readFileSync(file, 'utf8')).version;
}

/**
 * Resolve the version once per process: the npm `latest` dist-tag, else `package.json`.
 * @returns {Promise<{ version: string, source: 'npm' | 'package.json' }>}
 */
export async function latestVersion() {
  try {
    // The query string and no-cache skip a cached copy that can lag a fresh publish by minutes.
    const res = await fetch(`${REGISTRY_URL}?t=${Date.now()}`, {
      headers: {accept: 'application/json', 'cache-control': 'no-cache'},
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`registry answered ${res.status}`);
    const {version} = await res.json();
    if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) {
      throw new Error(`unexpected version ${JSON.stringify(version)}`);
    }
    return {version, source: 'npm'};
  } catch (err) {
    const version = packageVersion();
    console.warn(`[site] npm latest lookup failed (${err.message}); showing package.json ${version}`);
    return {version, source: 'package.json'};
  }
}

/**
 * Finds or creates the Pro project that a local bundle syncs to. Talks to the server only
 * through the client passed in.
 */
import { ProError } from "./pro-client.mjs";

/** @typedef {{ id: string, name: string, kind: string }} ServerProject */

const asProjects = (res) => (Array.isArray(res?.projects) ? res.projects : []);

/**
 * Looks up the repo project for a git origin.
 * @param {ReturnType<import("./pro-client.mjs").createProClient>} client
 * @param {{ name: string, origin: string | null, create: boolean }} want
 * `create` makes a repo project when none matches (what `mental sync` does); otherwise that is an error.
 * @returns {Promise<{ id: string, how: "existing" | "created" }>}
 * @throws {ProError} `no-origin`, `no-match` or `project-ambiguous`.
 */
export async function linkRepoByOrigin(client, { name, origin, create }) {
  if (!origin) {
    throw new ProError("no-origin", "This project has no git origin, so Mental cannot match it to a Pro project.");
  }
  const matches = asProjects(await client.listProjects(origin));
  if (matches.length === 1) return { id: matches[0].id, how: "existing" };
  if (matches.length > 1) {
    const err = new ProError("project-ambiguous", `${matches.length} Pro projects match ${origin}.`);
    err.hint = `Pick one with --project <id>: ${matches.map((p) => `${p.id} (${p.name})`).join(", ")}`;
    throw err;
  }
  if (!create) {
    const err = new ProError("no-match", `No Pro project has the origin ${origin}.`);
    err.hint = "Run `mental project link --create` to make one.";
    throw err;
  }
  // Another computer of this person can have created it since the list was read.
  const { project, existing } = await client.createProject({ name, kind: "repo", origin, reuse: true });
  return { id: project.id, how: existing ? "existing" : "created" };
}

/**
 * Finds the account's single `personal` project, or creates it.
 * @param {ReturnType<import("./pro-client.mjs").createProClient>} client
 * @param {{ name: string, create: boolean }} want
 * @returns {Promise<{ id: string, how: "existing" | "created" }>}
 * @throws {ProError} `no-personal-project` when none exists and `create` is false.
 */
export async function linkPersonal(client, { name, create }) {
  const mine = asProjects(await client.listProjects(null)).find((p) => p.kind === "personal");
  if (mine) return { id: mine.id, how: "existing" };
  if (!create) {
    const err = new ProError("no-personal-project", "This folder is not in a git repository, so there is nothing here to sync.");
    err.hint = "Go to the folder of your repository and run it there. To sync the notes that you keep outside repositories, run `mental project link --create` first.";
    throw err;
  }
  const { project } = await client.createProject({ name, kind: "personal" });
  return { id: project.id, how: "created" };
}

/**
 * Checks that this device can see a project and that its kind fits the bundle.
 * @param {ReturnType<import("./pro-client.mjs").createProClient>} client
 * @param {string} id
 * @param {{ personal: boolean }} want
 * @returns {Promise<ServerProject>}
 * @throws {ProError} `not-found` or `wrong-kind`.
 */
export async function verifyProject(client, id, { personal }) {
  const found = asProjects(await client.listProjects(null)).find((p) => p.id === id);
  if (!found) {
    const err = new ProError("not-found", `This device cannot see the Pro project ${id}.`);
    err.hint = "Check the id on the dashboard, or sign in to the account that owns it.";
    throw err;
  }
  if ((found.kind === "personal") !== personal) {
    throw new ProError("wrong-kind", personal ? "The personal bundle can only link to a personal project." : "A repo cannot link to the personal project.");
  }
  return found;
}

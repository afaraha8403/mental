/**
 * Takes the pictures of the web app for the docs, in light and dark: `node e2e/capture-docs.mjs`.
 * Runs the real Worker and dashboard with a fake GitHub, and tells the sample story of the docs: Ada and Ben work on
 * `acme/shop`. Writes `website/public/docs/app-<name>-<light|dark>.webp`.
 */
import { mkdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { makeHome, mentalAsync, startMental, waitFor } from "../../test/pro-helpers.mjs";
import { startServer } from "./harness.mjs";

const sharp = createRequire(new URL("../../website/package.json", import.meta.url))("sharp");
const OUT = fileURLToPath(new URL("../../website/public/docs/", import.meta.url));
const WIDTH = 1180;
const REPO = "acme/shop";
mkdirSync(OUT, { recursive: true });

const server = await startServer();
const browser = await chromium.launch();
const homes = [];
const { fake } = server.github;

const env = { MENTAL_PRO_SERVER: server.base, MENTAL_SKIP_UPDATE_CHECK: "1", MENTAL_PRO_BACKGROUND: "0" };

async function person(login, permission) {
  const page = await (await browser.newContext({ viewport: { width: WIDTH, height: 800 }, deviceScaleFactor: 2 })).newPage();
  fake.setPermission(REPO, login, permission);
  await page.goto(server.base);
  if (login === "ada") await shot(page, "sign-in");
  await page.getByRole("link", { name: "Continue with GitHub" }).click();
  await page.getByRole("button", { name: `Authorize as ${login}`, exact: true }).click();
  await page.getByRole("navigation", { name: "Main" }).waitFor();
  return { login, page, home: computer() };
}

function computer(name = REPO) {
  const home = makeHome({ origin: `git@github.com:${name}.git` });
  homes.push(home.home);
  return home;
}

async function mental(home, ...args) {
  const run = await mentalAsync(home.home, home.root, [...args, "--json"], env);
  if (run.status !== 0) throw new Error(`mental ${args.join(" ")}: ${run.stdout}${run.stderr}`);
  return JSON.parse(run.stdout).data;
}

const settle = async (page) => {
  await page.waitForFunction(() => !/Loading/.test(document.body.innerText));
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(0, 0);
};

/** One picture in both themes: the page down to its last line, or only `element`. */
async function shot(page, name, element) {
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
    await settle(page);
    const height = await page.evaluate(() => {
      const last = [...document.querySelectorAll("main *")].map((node) => node.getBoundingClientRect().bottom);
      return Math.min(1500, Math.ceil(Math.max(...last)) + 40);
    });
    const png = element ? await element.screenshot() : await page.screenshot({ fullPage: true, clip: { x: 0, y: 0, width: WIDTH, height } });
    await sharp(png).resize({ width: element ? undefined : WIDTH * 1.5 }).webp({ quality: 88 }).toFile(`${OUT}app-${name}-${theme}.webp`);
  }
  await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
  console.log(name);
}

async function connect(who, home, name, picture) {
  const run = startMental(home.home, home.root, ["login", "--no-open", "--json", "--name", name], env);
  const code = await waitFor(() => /([A-Z]{4}-[A-Z]{4})/.exec(run.stderr())?.[1], { what: "the code" });
  await who.page.goto(`${server.base}/device`);
  await who.page.getByLabel("Code from your terminal").pressSequentially(code);
  await who.page.getByRole("button", { name: "Continue" }).click();
  await who.page.getByText(/Only approve if you just ran/).waitFor();
  if (picture) await shot(who.page, picture);
  await who.page.getByRole("button", { name: "Approve", exact: true }).click();
  await who.page.getByRole("heading", { name: "Device approved" }).waitFor();
  await run.done;
}

try {
  for (const login of ["ada", "ben"]) fake.addUser({ login, email: `${login}@example.com` });
  for (const name of ["shop", "website", "handbook"]) fake.addRepo({ owner: "acme", name });
  fake.install("acme");

  for (const name of ["acme/website", "acme/handbook"]) fake.setPermission(name, "ada", "write");
  const ada = await person("ada", "admin");
  server.grantPro("ada@example.com");
  await ada.page.goto(server.base);
  await shot(ada.page, "start");
  await connect(ada, ada.home, "ada-laptop", "connect");

  await mental(ada.home, "decide", "--title", "Use Postgres for orders", "--body", "Orders need transactions across three tables.", "--tag", "database");
  await mental(ada.home, "note", "--title", "The payment sandbox needs TLS 1.2", "--body", "Older clients get a bare connection reset.", "--tag", "payments");
  await mental(ada.home, "attention", "--title", "Ask Ben who owns the refund webhook", "--kind", "direction", "--tag", "payments");
  await mental(ada.home, "journal", "--title", "Found the double charge in checkout", "--body", "Two clicks send two requests.", "--resume", "Add the idempotency key to POST /charges, then run the checkout tests");
  await mental(ada.home, "sync");
  const desktop = computer();
  await connect(ada, desktop, "ada-desktop");
  await mental(desktop, "sync");
  await ada.page.goto(`${server.base}/settings/security`);
  const unread = ada.page.getByRole("button", { name: /Mark as read/ });
  await unread.first().waitFor();
  for (let left = await unread.count(); left > 0; left--) {
    await unread.first().click();
    await waitFor(async () => (await unread.count()) < left, { what: "the notice is read" });
  }
  await ada.page.goto(server.base);
  await shot(ada.page, "repositories");
  await ada.page.getByRole("link", { name: new RegExp(REPO) }).click();
  await ada.page.getByRole("list", { name: "Notes" }).waitFor();
  await shot(ada.page, "notes");
  const repository = ada.page.url();
  await ada.page.goto(`${repository}/plan`);
  await shot(ada.page, "plan");

  server.grantRepo(REPO);
  const team = `${repository}/team`;
  const tab = (who) => who.page.getByRole("tabpanel");
  const click = (who, name) => who.page.getByRole("button", { name, exact: true }).click();
  await ada.page.goto(team);
  await shot(ada.page, "team-off");
  await click(ada, "Turn on team sync");
  await tab(ada).getByText(/Nobody has joined yet/).waitFor();
  await ada.page.goto(team);
  await shot(ada.page, "team-join");
  await click(ada, "Join team sync");
  await tab(ada).getByText(/You joined/).first().waitFor();

  const ben = await person("ben", "write");
  await connect(ben, ben.home, "ben-laptop");
  await mental(ben.home, "sync");
  await ben.page.goto((await mental(ben.home, "team", "join", "--no-open")).url);
  await click(ben, "Join team sync");
  await tab(ben).getByText(/You joined/).first().waitFor();
  for (const who of [ada, ben]) await mental(who.home, "sync");
  await mental(ada.home, "decide", "--title", "Use idempotency keys for payments", "--body", "A second click must not charge twice.", "--tag", "payments");
  await mental(ada.home, "journal", "--title", "Checkout sends an idempotency key", "--resume", "Run the checkout tests on staging");
  await mental(ben.home, "decide", "--title", "The refund webhook belongs to the orders service", "--body", "It owns the order state.", "--tag", "payments");
  for (const who of [ada, ben, ada]) await mental(who.home, "sync");

  await ada.page.goto(team);
  await click(ada, "Show my older notes");
  await ada.page.getByRole("checkbox", { name: /Use Postgres for orders/ }).check();
  await shot(ada.page, "team");
  await click(ada, "Leave team sync");
  await shot(ada.page, "team-leave", ada.page.getByRole("dialog"));
  await ada.page.keyboard.press("Escape");
  await waitFor(
    async () => {
      await ada.page.goto(repository);
      await click(ada, "Team");
      return /ben/.test(await ada.page.getByRole("list", { name: "Notes" }).innerText());
    },
    { what: "the note of Ben" },
  );
  await shot(ada.page, "team-notes");
  await ada.page.goto(`${server.base}/devices`);
  await ada.page.getByRole("heading", { name: "ada-laptop" }).waitFor();
  await shot(ada.page, "devices");
  await ada.page.goto(`${server.base}/settings/data`);
  await shot(ada.page, "settings-data");
} finally {
  await browser.close();
  server.stop();
  for (const home of homes) rmSync(home, { recursive: true, force: true });
}

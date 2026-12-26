export const SITE_URL = 'https://getmental.dev';
export const SITE_NAME = 'Mental CLI';
/** Latest released version (npm `latest`, else the repo `package.json`), inlined at build time. */
// Scripts that import this file in plain Node (no Vite define) see an empty string.
export const VERSION: string = typeof __MENTAL_VERSION__ === 'string' ? __MENTAL_VERSION__ : '';
export const INSTALL_CMD = 'npm i -g @balacode/mental';
/** One-line installers served by worker.js from public/. The npm line works everywhere. */
export const INSTALL_OPTIONS = [
  {label: 'macOS · Linux', command: 'curl -fsSL https://getmental.dev/install.sh | sh'},
  {label: 'Windows', command: 'irm https://getmental.dev/install.ps1 | iex'},
  {label: 'npm', command: INSTALL_CMD},
] as const;
export const GITHUB_URL = 'https://github.com/afaraha8403/mental';
export const NPM_URL = 'https://www.npmjs.com/package/@balacode/mental';
export const DOCS_URL = '/docs';
/** The Mental Pro dashboard: sign in, approve devices, manage teams. */
export const APP_URL = 'https://app.getmental.dev';

/** A page of the docs. `id` is the path of its markdown file below `docs/`, without `.md`. */
export type DocPage = {
  id: string;
  /** Short name in the sidebar. */
  label: string;
  /** Text for search engines, link previews, `llms.txt` and the search dialog. */
  description: string;
  /** Pages of a section. The sidebar shows them while the reader is in that section. */
  pages?: readonly DocPage[];
};

/** The docs in reading order. The sidebar, previous and next links, search and `llms.txt` all follow it. */
export const DOC_GROUPS: readonly {label: string; badge?: string; pages: readonly DocPage[]}[] = [
  {
    label: 'Get started',
    pages: [
      {id: 'readme', label: 'Overview', description: 'What Mental does, and where to find each part of the docs.'},
      {id: 'quickstart', label: 'Quickstart', description: 'Install Mental, save your place, and pick it up in a new chat. Five minutes.'},
      {id: 'install', label: 'Install and upgrade', description: 'Install Mental on macOS, Linux or Windows, control the first run, upgrade and uninstall.'},
      {id: 'concepts', label: 'How Mental works', description: 'The loop, the four kinds of record, and where they live, in pictures.'},
    ],
  },
  {
    label: 'Use Mental',
    pages: [
      {id: 'daily', label: 'A working day', description: 'Start, get interrupted, hand off and resume, with the exact commands.'},
      {id: 'records', label: 'Decisions, notes, loose ends', description: 'What to record, which kind of record to use, and how to keep records true.'},
      {id: 'search', label: 'Find what you wrote', description: 'Search, list, why, brief and pulse: get the right record back.'},
      {id: 'dashboard', label: 'The local dashboard', description: 'Browse every project in your browser. It runs on your computer only.'},
      {id: 'identity', label: 'Repositories and clones', description: 'How Mental knows which records belong to a repository, clone, fork or worktree.'},
      {id: 'backup', label: 'Back up and move', description: 'Back up your records, restore them, and move to a new computer.'},
      {id: 'track', label: 'Track your time', description: 'An optional clock for wall and billable hours, with a report for your client.'},
      {id: 'decide', label: 'Decision models', description: 'Add your own model key for better search, link suggestions and checks.'},
    ],
  },
  {
    label: 'Connect your agent',
    pages: [
      {
        id: 'agents',
        label: 'How agents use Mental',
        description: 'What an agent reads and writes, when, and what every supported app can do.',
        pages: [
          {id: 'agents/claude-code', label: 'Claude Code and Desktop', description: 'Set up Mental in Claude Code and Claude Desktop: skill, plugin, panel and hooks.'},
          {id: 'agents/cursor', label: 'Cursor', description: 'Set up Mental in Cursor: rule, skill, plugin and sidebar.'},
          {id: 'agents/copilot', label: 'Copilot and VS Code', description: 'Set up Mental in GitHub Copilot CLI and VS Code.'},
          {id: 'agents/codex', label: 'Codex', description: 'Set up Mental in Codex and the ChatGPT desktop app.'},
          {id: 'agents/opencode', label: 'OpenCode and others', description: 'Set up Mental in OpenCode, Antigravity and other agents that read skills.'},
          {id: 'agents/t3-code', label: 'T3 Code', description: 'Thread links, projects with several repositories and briefs in T3 Code.'},
          {id: 'agents/mcp', label: 'MCP server', description: 'Run Mental as an MCP server, and every tool it offers.'},
          {id: 'agents/hooks', label: 'Hooks', description: 'Optional hooks: a brief at the start of a session, and activity for time tracking.'},
        ],
      },
    ],
  },
  {
    label: 'Mental Pro',
    badge: 'Preview',
    pages: [
      {id: 'pro', label: 'What Pro adds', description: 'Sync between your computers, team sync and the web app. What is free and what is not.'},
      {id: 'pro/start', label: 'Set up sync', description: 'Connect your first computer, sync a repository, then add a second computer.'},
      {id: 'pro/sync', label: 'How sync works', description: 'What syncs and when, conflicts, held deletes and records that are held back.'},
      {id: 'pro/team', label: 'Share with your team', description: 'Turn team sync on for a GitHub repository, join, share, take back and leave.'},
      {id: 'pro/awareness', label: 'See what teammates do', description: 'What your teammates work on, and warnings before two people do the same work.'},
      {id: 'pro/app', label: 'The web app', description: 'A tour of app.getmental.dev: repositories, notes, team, computers and settings.'},
      {id: 'pro/github', label: 'GitHub sign-in and app', description: 'What Mental can see on GitHub, and how to install or remove the GitHub App.'},
      {id: 'pro/devices', label: 'Computers and profiles', description: 'Connect, rename and revoke computers, and use a work and a personal account.'},
      {id: 'pro/plans', label: 'Plans and limits', description: 'Account and repository plans, what happens when a plan ends, and exact limits.'},
      {id: 'pro/privacy', label: 'Privacy and security', description: 'What leaves your computer, who can read it, and how to export or delete it.'},
    ],
  },
  {
    label: 'Fix a problem',
    pages: [
      {id: 'troubleshooting', label: 'Troubleshooting', description: 'Find the message or symptom you see, and the way out. Every doctor check.'},
      {id: 'pro/troubleshooting', label: 'Sync problems', description: 'Sync stopped, sign-in problems, held records and every Pro error message.'},
    ],
  },
  {
    label: 'Reference',
    pages: [
      {
        id: 'cli',
        label: 'CLI commands',
        description: 'Every Mental command, its flags and examples.',
        pages: [
          {id: 'cli/daily', label: 'Daily', description: 'heartbeat, park, handoff, decide, attention, search and brief.'},
          {id: 'cli/lookup', label: 'Look up', description: 'why, where, status, pulse, list, show and more read commands.'},
          {id: 'cli/write', label: 'Write and correct', description: 'journal, note, supersede, obsolete and move.'},
          {id: 'cli/identity', label: 'Stores and backup', description: 'local, remap, split, link, backup, restore and import.'},
          {id: 'cli/setup', label: 'Setup and options', description: 'install, uninstall, option, track, hooks, serve, dashboard and doctor.'},
          {id: 'cli/pro', label: 'Mental Pro', description: 'login, logout, sync, project, profile, pro, team and focus.'},
        ],
      },
      {id: 'json', label: 'JSON and exit codes', description: 'The JSON envelope, error codes and exit codes for agents and scripts.'},
      {id: 'files', label: 'Files and format', description: 'Every folder and file Mental writes, and the format of each record.'},
      {id: 'config', label: 'Settings and variables', description: 'Options, the config file and every environment variable.'},
      {id: 'track-reference', label: 'Time tracking', description: 'Clock states, hooks, JSON fields and the export format.'},
      {id: 'glossary', label: 'Glossary', description: 'Every Mental word in one or two sentences.'},
    ],
  },
  {
    label: 'Background',
    pages: [
      {id: 'why', label: 'Why Mental', description: 'The problem Mental solves, its contract, and what it refuses to be.'},
      {id: 'research', label: 'The research', description: 'The studies on supervision, verification load and switching behind Mental.'},
      {id: 'benchmarks', label: 'Benchmarks', description: 'How fast Mental is, measured, and how to repeat it.'},
    ],
  },
];

/** The address of a docs page. */
export const docHref = (id: string) => (id === 'readme' ? '/docs' : `/docs/${id}`);

/** All docs pages in reading order, each with its group and, for a page of a section, its parent. */
export const DOC_PAGES: readonly (DocPage & {group: string; parent?: DocPage})[] = DOC_GROUPS.flatMap(
  ({label: group, pages}) =>
    pages.flatMap((page) => [
      {...page, group},
      ...(page.pages ?? []).map((child) => ({...child, group, parent: page})),
    ]),
);

export const README_URL = 'https://github.com/afaraha8403/mental#readme';
export const LICENSE_URL = 'https://github.com/afaraha8403/mental/blob/main/LICENSE';

export const DESCRIPTION =
  'Stop explaining your project every time you start a new chat. Your AI coding assistant saves decisions and next steps in plain files on your computer.';

export const TITLE = 'Mental CLI — Pick up where you left off';

export const OG_IMAGE = `${SITE_URL}/mental-social.png`;

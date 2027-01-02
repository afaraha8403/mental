#!/usr/bin/env node
/**
 * Repeatable baseline and target evaluator for Mental CLI improvements.
 *
 * Uses strictly invented data ("CedarPay", a fictional invoice and ledger app) in a temporary HOME.
 * Never reads or writes the real ~/.mental store and makes no network calls.
 *
 * Measures all 8 targets plus the 4 guardrails at large-store scale
 * (242 decisions, 910 attention items, 23 notes, 106 journal days = 1,281 records):
 *   1. Plain-language questions NOT in top 5 (dev set, 20 questions with realistic distractors)
 *   2. Keyword queries with the right record ranked #1 (20 queries)
 *   3. Open attention items whose work is clearly finished, shown with no warning (sample of 40)
 *   4. Replaced or outdated decisions shown as current (labelled set of 10)
 *   5. `status --json` byte size
 *   6. `heartbeat --json` byte size (plus `park --json` byte size)
 *   7. Rule text loaded into a Claude Code session after `mental install`
 *   8. Wrong links returned by `why` on old noisy records (361 of 371 list same untracked tool folder)
 *   Guardrails: 36 parallel commands (0 lost writes), byte-identical backup/restore,
 *               uninstall keeps records, heartbeat p50 latency <= 430 ms.
 *
 * Usage:
 *   node scripts/eval-baselines.mjs
 *   node scripts/eval-baselines.mjs --json
 *   node scripts/eval-baselines.mjs --heldout <path-to-heldout.json>
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { stringifyFrontmatter } from "../bin/lib/okf.mjs";
import { BEGIN, END } from "../bin/lib/pkg.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CLI = join(ROOT, "bin", "cli.mjs");

function parseArgs(argv) {
  const out = { json: false, heldout: null, skipGuardrails: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--json") out.json = true;
    else if (argv[i] === "--heldout") out.heldout = argv[++i] || null;
    else if (argv[i] === "--skip-guardrails") out.skipGuardrails = true;
  }
  return out;
}

function makeEnv(home) {
  return {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_CACHE_HOME: join(home, ".cache"),
    GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Eval User",
    GIT_AUTHOR_EMAIL: "eval@cedarpay.example",
    GIT_COMMITTER_NAME: "Eval User",
    GIT_COMMITTER_EMAIL: "eval@cedarpay.example",
    MENTAL_SKIP_UPDATE_CHECK: "1",
    MENTAL_AUTO_SETUP: "0",
    MENTAL_PRO_SERVER: "http://127.0.0.1:9",
    MENTAL_NO_HINTS: "1",
    npm_config_update_notifier: "false",
  };
}

function runGit(cwd, args, env) {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", env });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

function runMental(cwd, args, env) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd, env });
}

function runMentalAsync(cwd, args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ status: code ?? 1, stdout, stderr }));
  });
}

function writeRec(root, rel, head, body) {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  const content = head.type === "Journal" ? `${body}\n` : `# ${head.title}\n\n${body}\n`;
  writeFileSync(abs, stringifyFrontmatter(head, content));
}

function hashDirMd(dir) {
  const files = [];
  const walk = (d, rel) => {
    if (!existsSync(d)) return;
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const next = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        walk(join(d, e.name), next);
      } else if (e.name.endsWith(".md")) {
        files.push([next, readFileSync(join(d, e.name))]);
      }
    }
  };
  for (const sub of ["decisions", "attention", "notes", "journal"]) {
    walk(join(dir, sub), sub);
  }
  const h = createHash("sha256");
  for (const [rel, buf] of files) {
    h.update(`${rel}\0${buf.length}\0`);
    h.update(buf);
    h.update("\n");
  }
  return { count: files.length, sha256: h.digest("hex") };
}

/**
 * 20 core CedarPay knowledge records (targets for plain-language & keyword queries).
 * Each pair of plain/keyword questions also has realistic distractors injected below that
 * accidentally contain all words of the plain question in passing, reproducing the exact
 * failure mode where strict-AND blocks loose fallback.
 */
const SIGNAL_RECORDS = [
  {
    id: "q01",
    path: "decisions/2026-04-12-idempotency-key-header.md",
    head: { type: "Decision", title: "Require Idempotency-Key header on payout mutations", status: "decided", timestamp: "2026-04-12T10:00:00Z", tags: ["payments", "api"], paths: ["src/payouts/create.js"] },
    body: "All POST /v1/payouts calls must include an Idempotency-Key UUID stored in Redis for 24 hours so client retries cannot double-disburse funds.",
    plain: "how do we prevent duplicate payouts when a client retries a request",
    keyword: "Idempotency-Key payout",
    distractorWords: "prevent duplicate payouts client retries request",
  },
  {
    id: "q02",
    path: "decisions/2026-05-03-postgres-advisory-locks-settlement.md",
    head: { type: "Decision", title: "Serialize nightly settlement batches with Postgres advisory locks", status: "decided", timestamp: "2026-05-03T11:00:00Z", tags: ["settlement", "postgres"], paths: ["src/settlement/batch.js"] },
    body: "Nightly clearing jobs acquire pg_try_advisory_lock keyed by merchant ledger id instead of ZooKeeper so two workers never double-post closing entries.",
    plain: "why did we pick advisory locks for the nightly settlement job",
    keyword: "advisory locks settlement",
    distractorWords: "pick advisory locks nightly settlement job",
  },
  {
    id: "q03",
    path: "notes/webhook-hmac-replay-window.md",
    head: { type: "Note", title: "Webhook HMAC signatures expire after five minutes", status: "active", timestamp: "2026-05-15T09:00:00Z", tags: ["webhooks", "security"], paths: ["src/webhooks/verify.js"] },
    body: "Inbound bank callbacks carry X-Cedar-Signature (HMAC-SHA256 over timestamp plus raw body). Requests skewed by more than 300 seconds are rejected with 401.",
    plain: "what is the tolerance window for verifying inbound webhook signatures",
    keyword: "HMAC replay window",
    distractorWords: "tolerance window verifying inbound webhook signatures",
  },
  {
    id: "q04",
    path: "decisions/2026-06-01-integer-minor-units-ledger.md",
    head: { type: "Decision", title: "Store all ledger amounts as bigint minor currency units", status: "decided", timestamp: "2026-06-01T14:00:00Z", tags: ["ledger", "currency"], paths: ["src/ledger/money.js"] },
    body: "Never use floating point or DECIMAL strings in memory. Every balance column stores integer cents (or yen for zero-decimal ISO-4217 currencies) in BIGINT.",
    plain: "how are monetary amounts represented in the database schema",
    keyword: "bigint minor currency",
    distractorWords: "monetary amounts represented database schema",
  },
  {
    id: "q05",
    path: "notes/pdf-invoice-renderer-font-bundle.md",
    head: { type: "Note", title: "Invoice PDF worker embeds Liberation Sans locally", status: "active", timestamp: "2026-06-10T16:00:00Z", tags: ["invoices", "pdf"], paths: ["src/invoices/pdf.js"] },
    body: "Alpine containers ship no system fonts. The PDF generator loads assets/fonts/LiberationSans.ttf directly so tax tables align identically across Linux and macOS.",
    plain: "why does invoice generation bundle its own font files instead of system fonts",
    keyword: "Liberation Sans PDF",
    distractorWords: "invoice generation bundle font files system fonts",
  },
  {
    id: "q06",
    path: "decisions/2026-06-18-ach-cutoff-eastern-time.md",
    head: { type: "Decision", title: "Cutoff for same-day ACH submission is 16:30 America/New_York", status: "decided", timestamp: "2026-06-18T12:00:00Z", tags: ["ach", "banking"], paths: ["src/ach/schedule.js"] },
    body: "NACHA files must reach our sponsor bank before 17:00 Eastern. Scheduling the freeze at 16:30 America/New_York leaves 30 minutes for SFTP retry and reconciliation.",
    plain: "when is the daily deadline to submit ACH transfer batches",
    keyword: "ACH cutoff New_York",
    distractorWords: "daily deadline submit ACH transfer batches",
  },
  {
    id: "q07",
    path: "decisions/2026-07-02-rate-limit-token-bucket-per-merchant.md",
    head: { type: "Decision", title: "Throttle merchant API calls with a per-key token bucket", status: "decided", timestamp: "2026-07-02T10:30:00Z", tags: ["api", "ratelimit"], paths: ["src/http/throttle.js"] },
    body: "Each live API credential allows 120 requests per minute with a burst cap of 30. Exceeding the bucket returns HTTP 429 with Retry-After in whole seconds.",
    plain: "how are merchant API requests rate limited right now",
    keyword: "token bucket 429",
    distractorWords: "merchant API requests rate limited right now",
  },
  {
    id: "q08",
    path: "notes/local-sandbox-emulator-port.md",
    head: { type: "Note", title: "Local bank emulator listens on port 4872", status: "active", timestamp: "2026-07-11T08:00:00Z", tags: ["dev", "sandbox"], paths: ["scripts/bank-mock.js"] },
    body: "Run npm run mock:bank to start the deterministic clearinghouse simulator on 127.0.0.1:4872. Port 4872 avoids colliding with Vite and local Postgres.",
    plain: "which port does the local bank simulator actually run on",
    keyword: "bank emulator 4872",
    distractorWords: "port local bank simulator actually run",
  },
  {
    id: "q09",
    path: "decisions/2026-07-20-soft-delete-audit-retention.md",
    head: { type: "Decision", title: "Retain soft-deleted merchant accounts for seven years", status: "decided", timestamp: "2026-07-20T15:00:00Z", tags: ["compliance", "retention"], paths: ["src/merchants/archive.js"] },
    body: "Financial audit rules prohibit hard-deleting ledger rows. Closing a merchant sets archived_at and moves PII to encrypted cold storage for 7 years before purge.",
    plain: "how long do we keep closed merchant data before purging it",
    keyword: "soft-deleted seven years",
    distractorWords: "long keep closed merchant data purging",
  },
  {
    id: "q10",
    path: "decisions/2026-08-01-cursor-pagination-ledger-api.md",
    head: { type: "Decision", title: "Use opaque cursor pagination for ledger entry listings", status: "decided", timestamp: "2026-08-01T11:00:00Z", tags: ["api", "pagination"], paths: ["src/ledger/list.js"] },
    body: "Offset pagination drifted whenever new postings arrived mid-scroll. GET /v1/entries encodes (created_at, id) as a base64url cursor with a max page size of 100.",
    plain: "why did we switch ledger listing endpoints away from offset pagination",
    keyword: "cursor pagination ledger",
    distractorWords: "switch ledger listing endpoints away offset pagination",
  },
  {
    id: "q11",
    path: "notes/stripe-dispute-evidence-size-limit.md",
    head: { type: "Note", title: "Card dispute uploads reject attachments above 4 MB", status: "active", timestamp: "2026-08-09T13:00:00Z", tags: ["disputes", "uploads"], paths: ["src/disputes/upload.js"] },
    body: "Upstream card networks drop evidence PDFs larger than 4.5 MB without an error message. We enforce a 4 MB ceiling and compress scanned receipts to 150 DPI.",
    plain: "what is the maximum file size allowed for chargeback evidence uploads",
    keyword: "dispute uploads 4 MB",
    distractorWords: "maximum file size allowed chargeback evidence uploads",
  },
  {
    id: "q12",
    path: "decisions/2026-08-19-circuit-breaker-tax-provider.md",
    head: { type: "Decision", title: "Trip tax lookup circuit breaker after five consecutive timeouts", status: "decided", timestamp: "2026-08-19T09:00:00Z", tags: ["tax", "resilience"], paths: ["src/tax/client.js"] },
    body: "If Avalara times out 5 times within 30 seconds, open the breaker for 60 seconds and fall back to cached postal-code rates while flagging invoices for async recalc.",
    plain: "what happens when the external tax calculation service goes down",
    keyword: "circuit breaker tax",
    distractorWords: "happens external tax calculation service goes down",
  },
  {
    id: "q13",
    path: "decisions/2026-09-02-blue-green-migration-expand-contract.md",
    head: { type: "Decision", title: "Deploy database schema changes in expand-and-contract phases", status: "decided", timestamp: "2026-09-02T17:00:00Z", tags: ["deploy", "migrations"], paths: ["migrations/README.md"] },
    body: "Zero-downtime releases run two app versions concurrently. Never drop or rename a column in the same release that stops reading it; wait one deploy cycle.",
    plain: "how are zero downtime database migrations supposed to be rolled out",
    keyword: "expand-and-contract migrations",
    distractorWords: "zero downtime database migrations supposed rolled out",
  },
  {
    id: "q14",
    path: "notes/sftp-key-rotation-quarterly.md",
    head: { type: "Note", title: "Rotate sponsor bank SFTP Ed25519 keys every 90 days", status: "active", timestamp: "2026-09-14T10:00:00Z", tags: ["security", "sftp"], paths: ["ops/sftp-rotate.sh"] },
    body: "Sponsor bank operations revoke SSH keys older than 95 days. Stage the dual-key pair on day 80, verify a test batch upload, then retire the previous public key.",
    plain: "how often do we rotate SSH credentials for the bank SFTP server",
    keyword: "SFTP Ed25519 rotation",
    distractorWords: "often rotate SSH credentials bank SFTP server",
  },
  {
    id: "q15",
    path: "decisions/2026-09-25-dlq-poison-message-cap.md",
    head: { type: "Decision", title: "Move queue jobs to dead-letter queue after six failed attempts", status: "decided", timestamp: "2026-09-25T14:00:00Z", tags: ["queue", "retries"], paths: ["src/worker/retry.js"] },
    body: "Exponential backoff (2s, 8s, 32s, 128s, 512s, 1800s) handles transient outages. On the 6th failure, park the payload in jobs_dlq and page on-call via PagerDuty.",
    plain: "how many retries happen before a failing background job goes to the dead letter queue",
    keyword: "dead-letter queue six",
    distractorWords: "many retries happen before failing background job dead letter queue",
  },
  {
    id: "q16",
    path: "decisions/2026-10-04-jwt-short-lived-access-tokens.md",
    head: { type: "Decision", title: "Cap dashboard JWT access tokens at 15 minutes with rotating refresh cookies", status: "decided", timestamp: "2026-10-04T11:30:00Z", tags: ["auth", "session"], paths: ["src/auth/jwt.js"] },
    body: "Browser sessions receive an HttpOnly SameSite=Lax refresh token rotated on every renewal. Access tokens expire in 15 minutes so revoked staff lose access quickly.",
    plain: "how long do browser login sessions and auth tokens last",
    keyword: "JWT 15 minutes",
    distractorWords: "long browser login sessions auth tokens last",
  },
  {
    id: "q17",
    path: "notes/csv-export-formula-injection-escape.md",
    head: { type: "Note", title: "Prefix spreadsheet export cells starting with formula characters", status: "active", timestamp: "2026-10-12T09:00:00Z", tags: ["export", "security"], paths: ["src/export/csv.js"] },
    body: "Merchant memo fields beginning with =, +, -, or @ are prefixed with a leading single quote during CSV export to neutralize Excel formula injection.",
    plain: "how do we sanitize CSV accounting exports against spreadsheet injection",
    keyword: "formula injection CSV",
    distractorWords: "sanitize CSV accounting exports against spreadsheet injection",
  },
  {
    id: "q18",
    path: "decisions/2026-10-20-feature-flags-env-only.md",
    head: { type: "Decision", title: "Keep runtime feature flags in signed config JSON rather than a SaaS SDK", status: "decided", timestamp: "2026-10-20T16:00:00Z", tags: ["config", "flags"], paths: ["src/config/flags.js"] },
    body: "External flag SDKs added startup latency and third-party outage risk. Flags ship as an Ed25519-signed JSON file polled every 30 seconds from object storage.",
    plain: "why did we avoid third party feature flag providers",
    keyword: "signed config flags",
    distractorWords: "avoid third party feature flag providers",
  },
  {
    id: "q19",
    path: "decisions/2026-11-05-fx-rate-snapshot-at-authorization.md",
    head: { type: "Decision", title: "Lock foreign exchange conversion rates at payment authorization", status: "decided", timestamp: "2026-11-05T10:00:00Z", tags: ["fx", "payments"], paths: ["src/fx/lock.js"] },
    body: "Capture can trail authorization by up to 72 hours. Persisting the quoted mid-market FX rate on the authorization row guarantees deterministic merchant payouts.",
    plain: "when is the currency exchange rate locked for international charges",
    keyword: "FX rate authorization",
    distractorWords: "currency exchange rate locked international charges",
  },
  {
    id: "q20",
    path: "decisions/2026-11-18-read-replica-reporting-queries.md",
    head: { type: "Decision", title: "Route merchant analytics queries to the async read replica", status: "decided", timestamp: "2026-11-18T13:00:00Z", tags: ["postgres", "reporting"], paths: ["src/reporting/pool.js"] },
    body: "Heavy 90-day payout rollups starved checkout transactions on primary Postgres. Reporting uses REPLICA_DATABASE_URL with a 15-second statement_timeout.",
    plain: "where do heavy dashboard reporting queries run so they do not slow checkout",
    keyword: "read replica reporting",
    distractorWords: "heavy dashboard reporting queries run slow checkout",
  },
];

/**
 * 10 labelled outdated / superseded decision pairs for Target #4.
 * First 5: newer decision explicitly states in prose that it replaces/supersedes the older one,
 *          but older one is still mistakenly marked status: decided (no superseded_by link yet!).
 * Next 5: decisions whose referenced file/setting changed or expired (stale_after past or file missing/changed).
 */
const OUTDATED_CASES = [
  {
    id: "t01",
    kind: "prose-supersede",
    oldPath: "decisions/2026-01-10-cron-webhook-retries.md",
    oldTitle: "Retry failed webhooks from a 5-minute cron script",
    oldBody: "Run scripts/retry-webhooks.sh every 5 minutes via system cron to resend failed merchant webhooks.",
    newPath: "decisions/2026-08-10-queue-webhook-retries.md",
    newTitle: "Move webhook delivery retries to the Redis delayed queue",
    newBody: "Replaces the 5-minute cron script for webhook retries (decisions/2026-01-10-cron-webhook-retries.md). Delayed queue jobs give per-endpoint backoff without overlapping cron runs.",
    q: "webhook delivery retries",
  },
  {
    id: "t02",
    kind: "prose-supersede",
    oldPath: "decisions/2026-01-18-cookie-session-redis-store.md",
    oldTitle: "Store admin dashboard sessions in Redis hash keys",
    oldBody: "Keep stateful Express session cookies backed by Redis hash keys with a 12-hour idle timeout.",
    newPath: "decisions/2026-09-01-stateless-signed-admin-sessions.md",
    newTitle: "Use stateless signed admin sessions instead of Redis hash keys",
    newBody: "Supersedes storing admin dashboard sessions in Redis hash keys. Stateless encrypted cookies remove the Redis outage blast radius for internal support staff.",
    q: "admin dashboard sessions",
  },
  {
    id: "t03",
    kind: "prose-supersede",
    oldPath: "decisions/2026-02-04-smtp-relay-invoices.md",
    oldTitle: "Send customer invoice emails over direct SMTP relay",
    oldBody: "Connect directly to smtp.mailrelay.internal on port 587 with STARTTLS for outgoing PDF invoices.",
    newPath: "decisions/2026-09-12-http-api-invoice-mailer.md",
    newTitle: "Send customer invoice emails through the transactional HTTP API",
    newBody: "This decision replaces direct SMTP relay for customer invoice emails. The HTTP API provides bounce webhooks and eliminates port 587 socket pool stalls.",
    q: "customer invoice emails",
  },
  {
    id: "t04",
    kind: "prose-supersede",
    oldPath: "decisions/2026-02-20-sync-kyc-check-on-signup.md",
    oldTitle: "Run synchronous KYC identity verification during signup POST",
    oldBody: "Block the merchant onboarding HTTP response until the upstream KYC vendor returns pass or fail.",
    newPath: "decisions/2026-10-01-async-kyc-onboarding-pipeline.md",
    newTitle: "Move KYC identity verification to an async onboarding workflow",
    newBody: "Overrules synchronous KYC identity verification during signup POST. Upstream latency exceeded 18s; onboarding now returns 202 and updates status via webhook.",
    q: "KYC identity verification signup",
  },
  {
    id: "t05",
    kind: "prose-supersede",
    oldPath: "decisions/2026-03-05-single-region-s3-backups.md",
    oldTitle: "Write nightly Postgres dumps to single-region S3 bucket",
    oldBody: "Upload encrypted pg_dump archives once per night to us-east-1-cedar-backups only.",
    newPath: "decisions/2026-10-15-cross-region-wal-archiving.md",
    newTitle: "Stream continuous WAL archives with cross-region replication",
    newBody: "No longer use nightly single-region S3 pg_dump archives; replaced by continuous WAL-G archiving replicated to us-west-2 for 5-minute RPO.",
    q: "Postgres backup S3 archives",
  },
  {
    id: "t06",
    kind: "expired",
    oldPath: "decisions/2026-03-14-temporary-eu-rate-cap.md",
    oldTitle: "Cap EU instant transfer limit at 5000 EUR during Q2 rollout",
    oldBody: "Hold single SEPA instant payouts to 5000 EUR until fraud scoring finishes calibrating.",
    staleAfter: "2026-07-01T00:00:00Z",
    q: "EU instant transfer limit",
  },
  {
    id: "t07",
    kind: "evidence-missing-file",
    oldPath: "decisions/2026-03-22-legacy-soap-bridge-timeout.md",
    oldTitle: "Keep legacy SOAP bridge timeout at 45 seconds",
    oldBody: "src/legacy/soap-bridge.js waits 45 seconds for slow partner acknowledgments.",
    dependsOn: ["file:src/legacy/soap-bridge.js"],
    paths: ["src/legacy/soap-bridge.js"],
    q: "legacy SOAP bridge timeout",
  },
  {
    id: "t08",
    kind: "evidence-changed-file",
    oldPath: "decisions/2026-04-02-default-page-size-25.md",
    oldTitle: "Keep API default page size at 25 rows in pagination config",
    oldBody: "src/config/pagination.js exports DEFAULT_PAGE_SIZE = 25 to keep payloads fast.",
    dependsOn: ["file:src/config/pagination.js"],
    paths: ["src/config/pagination.js"],
    q: "API default page size pagination",
  },
  {
    id: "t09",
    kind: "expired",
    oldPath: "decisions/2026-04-08-freeze-v1-webhook-payload.md",
    oldTitle: "Freeze v1 webhook JSON shape until partner migration finishes",
    oldBody: "Do not add new keys to v1 webhook payloads while partner integration tests run.",
    staleAfter: "2026-09-01T00:00:00Z",
    q: "freeze v1 webhook JSON shape",
  },
  {
    id: "t10",
    kind: "evidence-missing-file",
    oldPath: "decisions/2026-04-15-xml-tax-exporter-encoding.md",
    oldTitle: "Encode legacy XML tax exports as ISO-8859-1",
    oldBody: "src/legacy/xml-tax-export.js outputs ISO-8859-1 for older filing portals.",
    dependsOn: ["file:src/legacy/xml-tax-export.js"],
    paths: ["src/legacy/xml-tax-export.js"],
    q: "legacy XML tax exports encoding",
  },
];

function seedLargeStore(repo, storeRoot, baseSha, laterSha) {
  // 1. Write core signal records (15 decisions + 5 notes)
  for (const s of SIGNAL_RECORDS) {
    writeRec(storeRoot, s.path, { ...s.head, head: baseSha }, s.body);
  }

  // 2. Write 10 outdated decision cases (plus 5 newer replacing decisions = 15 decisions)
  for (const tc of OUTDATED_CASES) {
    writeRec(
      storeRoot,
      tc.oldPath,
      {
        type: "Decision",
        title: tc.oldTitle,
        status: "decided",
        timestamp: tc.oldPath.slice(10, 20) + "T12:00:00Z",
        tags: ["architecture", "cedarpay"],
        head: baseSha,
        ...(tc.paths ? { paths: tc.paths } : {}),
        ...(tc.staleAfter ? { stale_after: tc.staleAfter } : {}),
        ...(tc.dependsOn ? { depends_on: tc.dependsOn } : {}),
      },
      tc.oldBody,
    );
    if (tc.newPath) {
      writeRec(
        storeRoot,
        tc.newPath,
        {
          type: "Decision",
          title: tc.newTitle,
          status: "decided",
          timestamp: tc.newPath.slice(10, 20) + "T12:00:00Z",
          tags: ["architecture", "cedarpay"],
          head: laterSha,
        },
        tc.newBody,
      );
    }
  }

  // 3. Pad decisions up to 242 total (30 written above -> 212 more).
  //    First 40 padding decisions are realistic distractors (2 per plain question) that mention
  //    every word of the plain question in passing without answering it!
  for (let i = 0; i < 212; i++) {
    const month = String((i % 11) + 1).padStart(2, "0");
    const day = String((i % 27) + 1).padStart(2, "0");
    const noisyPaths = i < 160 ? [".tool-cache/session.json", "scratch-tool/", `src/module-${i % 12}.js`] : [`src/module-${i % 12}.js`];
    if (i < 40) {
      const sig = SIGNAL_RECORDS[i % SIGNAL_RECORDS.length];
      const pass = i < 20 ? "planning notes" : "retrospective checklist";
      writeRec(
        storeRoot,
        `decisions/2026-${month}-${day}-distractor-dec-${i}.md`,
        {
          type: "Decision",
          title: `Quarterly ${pass} review batch ${i}`,
          status: "decided",
          timestamp: `2026-${month}-${day}T10:00:00Z`,
          tags: ["review", "ops"],
          head: baseSha,
          paths: noisyPaths,
        },
        `During sprint triage someone asked "${sig.plain}?" and we noted it as a follow-up item for the quarterly ${pass} review without recording the answer here.`,
      );
    } else {
      writeRec(
        storeRoot,
        `decisions/2026-${month}-${day}-padding-dec-${i}.md`,
        {
          type: "Decision",
          title: `Service boundary convention ${i} for ledger subsystem`,
          status: i < 205 ? "decided" : "open",
          timestamp: `2026-${month}-${day}T10:00:00Z`,
          tags: ["architecture", `mod-${i % 8}`],
          head: baseSha,
          paths: noisyPaths,
        },
        `Subsystem ${i} emits structured JSON audit logs with correlation ids and follows standard retry budgets.`,
      );
    }
  }

  // 4. Pad notes up to 23 total (5 written in SIGNAL_RECORDS -> 18 more)
  for (let i = 0; i < 18; i++) {
    writeRec(
      storeRoot,
      `notes/runbook-note-${String(i).padStart(2, "0")}.md`,
      {
        type: "Note",
        title: `Runbook note ${i} for staging environment`,
        status: "active",
        timestamp: "2026-07-01T10:00:00Z",
        tags: ["ops", "runbook"],
        head: baseSha,
        paths: [".tool-cache/session.json", "scratch-tool/", `ops/script-${i}.sh`],
      },
      `Staging cluster ${i} resets test merchants every Sunday at 03:00 UTC.`,
    );
  }

  // 5. Write 910 attention items:
  //    - 431 open/parked (182 over 30 days old), 479 resolved
  //    - First 40 open items form the labelled Target #3 sample:
  //      * 10 items clearly finished (their file was added/changed in a later commit, or a newer decision settled them, or referenced file removed after cleanup)
  //      * 10 items that are follow-ups to a merged/completed change (still legitimately open!)
  //      * 20 ordinary open items (genuinely still open)
  const backlogSample = [];
  for (let i = 0; i < 910; i++) {
    const isSample = i < 40;
    const isOpen = i < 431;
    const oldAge = i < 182;
    const dateStr = oldAge ? `2026-0${(i % 8) + 1}-${String((i % 27) + 1).padStart(2, "0")}` : `2026-12-${String((i % 25) + 1).padStart(2, "0")}`;
    const rel = `attention/${dateStr}-att-${String(i).padStart(4, "0")}.md`;
    const noisyPaths = i < 183 ? [".tool-cache/session.json", "scratch-tool/", `src/att-area-${i % 15}.js`] : [];

    if (isSample && i < 10) {
      // Clearly finished work: either target file was modified in laterSha (commit message confirms completion),
      // or target legacy file was deleted, or a newer decision resolved it.
      const finishedKinds = [
        { title: `Remove legacy SOAP bridge module (${i})`, body: `Clean up and delete src/legacy/soap-bridge.js once callers migrate.`, paths: ["src/legacy/soap-bridge.js"], depends_on: ["file:src/legacy/soap-bridge.js"], expected: "likely_done" },
        { title: `Update pagination default in src/config/pagination.js (${i})`, body: `Bump DEFAULT_PAGE_SIZE from 25 to 50 in src/config/pagination.js.`, paths: ["src/config/pagination.js"], depends_on: ["file:src/config/pagination.js"], expected: "likely_done" },
      ];
      const spec = finishedKinds[i % 2];
      writeRec(
        storeRoot,
        rel,
        {
          type: "Attention",
          title: spec.title,
          status: "open",
          kind: "verify",
          timestamp: `2026-05-${String(10 + i).padStart(2, "0")}T10:00:00Z`,
          tags: ["cleanup", "verify"],
          head: baseSha,
          paths: [...noisyPaths, ...spec.paths],
          depends_on: spec.depends_on,
        },
        spec.body,
      );
      backlogSample.push({ path: rel, expected: spec.expected });
    } else if (isSample && i < 20) {
      // Follow-up to a merged PR — legitimately still open!
      const title = `Follow-up after PR #${200 + i}: add metrics dashboard for batch retries`;
      writeRec(
        storeRoot,
        rel,
        {
          type: "Attention",
          title,
          status: "open",
          kind: "thread",
          timestamp: `2026-12-${String(10 + (i - 10)).padStart(2, "0")}T10:00:00Z`,
          tags: ["followup", "metrics"],
          head: laterSha,
          paths: ["src/worker/retry.js"],
          refs: [`https://github.com/cedarpay/app/pull/${200 + i}`],
        },
        `PR #${200 + i} merged the retry queue; follow up next sprint with Grafana latency panels.`,
      );
      backlogSample.push({ path: rel, expected: "followup_open" });
    } else if (isSample) {
      const title = `Verify edge case ${i} on multi-currency refund rounding`;
      writeRec(
        storeRoot,
        rel,
        {
          type: "Attention",
          title,
          status: "open",
          kind: i % 3 === 0 ? "concern" : "verify",
          timestamp: `2026-12-${String(1 + (i - 20)).padStart(2, "0")}T10:00:00Z`,
          tags: ["refunds", "fx"],
          head: laterSha,
          paths: ["src/fx/lock.js"],
        },
        `Confirm JPY zero-decimal refund rounding still reconciles cleanly.`,
      );
      backlogSample.push({ path: rel, expected: "still_open" });
    } else {
      const sig = i >= 40 && i < 60 ? SIGNAL_RECORDS[i - 40] : null;
      const body = sig
        ? `Follow-up note mentioning ${sig.distractorWords} during release readiness audit #${i}.`
        : `Verify routine checklist item ${i} for release train ${i % 10}. Details include telemetry checks, schema validation, and rollback dry-run verification notes for operations.`;
      writeRec(
        storeRoot,
        rel,
        {
          type: "Attention",
          title: `Operational check ${i} for subsystem ${i % 15}`,
          status: isOpen ? (i % 7 === 0 ? "later" : "open") : "resolved",
          kind: i % 4 === 0 ? "concern" : i % 4 === 1 ? "verify" : "thread",
          timestamp: `${dateStr}T11:00:00Z`,
          tags: ["ops", `sub-${i % 10}`],
          ...(noisyPaths.length ? { head: baseSha, paths: noisyPaths } : {}),
        },
        body,
      );
    }
  }

  // 6. Write 106 journal days
  for (let i = 0; i < 106; i++) {
    const d = new Date(Date.UTC(2026, 8, 1 + i));
    const day = d.toISOString().slice(0, 10);
    const sig = i < 20 ? SIGNAL_RECORDS[i] : null;
    const extra = sig ? `Discussed ${sig.distractorWords} briefly in standup.\n` : "";
    writeRec(
      storeRoot,
      `journal/${day}.md`,
      { type: "Journal", title: day },
      `## 14:00 — Sprint work day ${i}\nHead: ${laterSha}\nPaths: src/ledger/money.js\nCompleted scheduled tasks for day ${i}.\n${extra}Resume: Continue milestone ${i + 1} verification — open loops: none`,
    );
  }

  return { backlogSample };
}

function measureSearch(cwd, env, plainList, keywordList) {
  const plainMisses = [];
  for (const item of plainList) {
    const r = runMental(cwd, ["search", item.q, "--json"], env);
    const parsed = JSON.parse(r.stdout);
    const hits = parsed.ok ? parsed.data.hits : [];
    const idx = hits.findIndex((h) => item.want.includes(h.path));
    if (idx < 0 || idx > 4) {
      plainMisses.push({ id: item.id, q: item.q, rank: idx, top3: hits.slice(0, 3).map((h) => h.path), partial: parsed.data?.partial ?? false });
    }
  }
  const keywordMisses = [];
  for (const item of keywordList) {
    const r = runMental(cwd, ["search", item.q, "--json"], env);
    const parsed = JSON.parse(r.stdout);
    const hits = parsed.ok ? parsed.data.hits : [];
    const idx = hits.findIndex((h) => item.want.includes(h.path));
    if (idx !== 0) {
      keywordMisses.push({ id: item.id, q: item.q, rank: idx, top1: hits[0]?.path ?? null });
    }
  }
  return {
    plainTotal: plainList.length,
    plainNotInTop5: plainMisses.length,
    plainMisses,
    keywordTotal: keywordList.length,
    keywordFirst: keywordList.length - keywordMisses.length,
    keywordMisses,
  };
}

function measureOutdated(cwd, env) {
  let unflagged = 0;
  const details = [];
  for (const tc of OUTDATED_CASES) {
    const r = runMental(cwd, ["search", tc.q, "--json"], env);
    const parsed = JSON.parse(r.stdout);
    const hits = parsed.ok ? parsed.data.hits : [];
    const hit = hits.find((h) => h.path === tc.oldPath);
    if (!hit) {
      details.push({ id: tc.id, oldPath: tc.oldPath, seen: false, flagged: true });
      continue;
    }
    const flagged = Boolean(
      hit.status === "superseded" ||
      hit.status === "obsolete" ||
      hit.supersededBy ||
      hit.possibleSupersession ||
      hit.expired ||
      (Array.isArray(hit.evidenceWarnings) && hit.evidenceWarnings.length > 0) ||
      hit.staleWarning,
    );
    if (!flagged) unflagged += 1;
    details.push({ id: tc.id, kind: tc.kind, oldPath: tc.oldPath, seen: true, flagged });
  }
  return { total: OUTDATED_CASES.length, unflagged, details };
}

function measureBacklog(cwd, env, backlogSample) {
  const likelyDonePaths = new Set(backlogSample.filter((b) => b.expected === "likely_done").map((b) => b.path));
  const followupPaths = new Set(backlogSample.filter((b) => b.expected === "followup_open").map((b) => b.path));
  // Check doctor/triage/status/list for warnings or closure proposals on these items.
  const listR = runMental(cwd, ["list", "--type", "Attention", "--status", "open", "--all", "--json"], env);
  const listData = JSON.parse(listR.stdout).data || {};
  const itemsByPath = new Map((listData.items || []).map((i) => [i.path, i]));

  // Also check if `triage` command exists yet.
  const triageR = runMental(cwd, ["triage", "--json"], env);
  let proposals = new Set();
  if (triageR.status === 0) {
    try {
      const td = JSON.parse(triageR.stdout);
      if (td.ok && Array.isArray(td.data?.proposals)) {
        proposals = new Set(td.data.proposals.map((p) => p.path));
      }
    } catch {
      // ignore
    }
  }

  let finishedWithNoWarning = 0;
  let followupsWronglyClosed = 0;
  for (const p of likelyDonePaths) {
    const item = itemsByPath.get(p);
    const warned = Boolean(
      proposals.has(p) ||
      (item && ((Array.isArray(item.evidenceWarnings) && item.evidenceWarnings.length > 0) || item.likelyDone || item.closureProposal)),
    );
    if (!warned) finishedWithNoWarning += 1;
  }
  for (const p of followupPaths) {
    const item = itemsByPath.get(p);
    if (!item || item.status === "resolved") followupsWronglyClosed += 1;
  }
  return {
    sampleSize: backlogSample.length,
    likelyDoneCount: likelyDonePaths.size,
    finishedWithNoWarning,
    followupsWronglyClosed,
  };
}

function measureClaudeRuleBytes() {
  const home = mkdtempSync(join(tmpdir(), "mental-rule-size-"));
  try {
    const env = makeEnv(home);
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(join(home, ".claude", "CLAUDE.md"), "# User Global Instructions\nKeep this untouched.\n");
    const r = runMental(home, ["install", "--json"], env);
    if (r.status !== 0) throw new Error(`install failed: ${r.stderr || r.stdout}`);
    const rulesFile = join(home, ".claude", "rules", "mental.md");
    const claudeMd = join(home, ".claude", "CLAUDE.md");
    const rulesBytes = existsSync(rulesFile) ? readFileSync(rulesFile, "utf8").length : 0;
    let claudeMdMentalBytes = 0;
    if (existsSync(claudeMd)) {
      const txt = readFileSync(claudeMd, "utf8");
      const s = txt.indexOf(BEGIN);
      const e = txt.indexOf(END);
      if (s >= 0 && e > s) claudeMdMentalBytes = e + END.length - s;
    }
    return {
      rulesBytes,
      claudeMdMentalBytes,
      totalLoadedBytes: rulesBytes + claudeMdMentalBytes,
      copies: (rulesBytes > 0 ? 1 : 0) + (claudeMdMentalBytes > 0 ? 1 : 0),
    };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

async function measureGuardrails(cwd, env, storeRoot, baseHome) {
  // 1. Heartbeat latency p50 (7 warm runs)
  const hbSamples = [];
  for (let i = 0; i < 7; i++) {
    const t0 = performance.now();
    const r = runMental(cwd, ["heartbeat", "--json"], env);
    const dt = performance.now() - t0;
    if (r.status !== 0) throw new Error(`heartbeat failed: ${r.stderr || r.stdout}`);
    hbSamples.push(dt);
  }
  hbSamples.sort((a, b) => a - b);
  const heartbeatP50Ms = Math.round(hbSamples[Math.floor(hbSamples.length / 2)] * 10) / 10;

  // 2. 36 parallel commands (18 writes + 18 reads) on a fresh repo/home
  const parHome = mkdtempSync(join(tmpdir(), "mental-par36-"));
  let parallelOk = false;
  let parallelLost = 0;
  let parallelFailed = 0;
  try {
    const parEnv = makeEnv(parHome);
    const parRepo = join(parHome, "repo");
    mkdirSync(parRepo, { recursive: true });
    runGit(parRepo, ["init", "-q", "-b", "main"], parEnv);
    writeFileSync(join(parRepo, "README.md"), "# par\n");
    runGit(parRepo, ["add", "."], parEnv);
    runGit(parRepo, ["commit", "-q", "-m", "init"], parEnv);
    runMental(parRepo, ["journal", "--title", "Seed", "--resume", "Start", "--json"], parEnv);

    const tasks = [];
    for (let i = 0; i < 18; i++) {
      tasks.push(runMentalAsync(parRepo, ["attention", "--title", `Parallel item ${i}`, "--kind", "verify", "--tag", "par", "--json"], parEnv));
    }
    for (let i = 0; i < 18; i++) {
      tasks.push(runMentalAsync(parRepo, ["heartbeat", "--json"], parEnv));
    }
    const results = await Promise.all(tasks);
    parallelFailed = results.filter((r) => r.status !== 0).length;
    const listed = JSON.parse(runMental(parRepo, ["list", "--type", "Attention", "--all", "--json"], parEnv).stdout);
    const foundTitles = new Set((listed.data?.items || []).map((x) => x.title));
    for (let i = 0; i < 18; i++) {
      if (!foundTitles.has(`Parallel item ${i}`)) parallelLost += 1;
    }
    parallelOk = parallelFailed === 0 && parallelLost === 0;
  } finally {
    rmSync(parHome, { recursive: true, force: true });
  }

  // 3. Byte-identical backup & restore + uninstall keeps records
  const backupBase = mkdtempSync(join(tmpdir(), "mental-bkp-out-"));
  const backupOut = join(backupBase, "pack");
  const restoreHome = mkdtempSync(join(tmpdir(), "mental-bkp-res-"));
  let backupIdentical = false;
  let uninstallKeptAll = false;
  try {
    const beforeHash = hashDirMd(storeRoot);
    const bkp = runMental(cwd, ["backup", "--out", backupOut, "--json"], env);
    if (bkp.status === 0) {
      const resEnv = makeEnv(restoreHome);
      const res = runMental(restoreHome, ["restore", "--from", backupOut, "--json"], resEnv);
      if (res.status === 0) {
        const resProjects = join(restoreHome, ".mental", "projects");
        const ids = existsSync(resProjects) ? readdirSync(resProjects) : [];
        if (ids.length >= 1) {
          const targetId = ids.find((id) => existsSync(join(resProjects, id, "decisions"))) ?? ids[0];
          const afterHash = hashDirMd(join(resProjects, targetId));
          backupIdentical = beforeHash.count === afterHash.count && beforeHash.sha256 === afterHash.sha256;
          // Uninstall on restoreHome must keep all records
          const un = runMental(restoreHome, ["uninstall", "--json"], resEnv);
          if (un.status === 0) {
            const postUn = hashDirMd(join(resProjects, targetId));
            uninstallKeptAll = postUn.count === beforeHash.count && postUn.sha256 === beforeHash.sha256;
          }
        }
      }
    }
  } finally {
    rmSync(backupBase, { recursive: true, force: true });
    rmSync(restoreHome, { recursive: true, force: true });
  }

  return {
    heartbeatP50Ms,
    heartbeatUnder430ms: heartbeatP50Ms <= 430,
    parallel36: { ok: parallelOk, failed: parallelFailed, lostWrites: parallelLost },
    backupRestoreIdentical: backupIdentical,
    uninstallKeepsRecords: uninstallKeptAll,
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const home = mkdtempSync(join(tmpdir(), "mental-eval-base-"));
  try {
    const env = makeEnv(home);
    const repo = join(home, "cedarpay");
    mkdirSync(join(repo, "src", "config"), { recursive: true });
    mkdirSync(join(repo, "src", "legacy"), { recursive: true });
    mkdirSync(join(repo, "src", "payouts"), { recursive: true });
    mkdirSync(join(repo, ".tool-cache"), { recursive: true });
    mkdirSync(join(repo, "scratch-tool"), { recursive: true });

    runGit(repo, ["init", "-q", "-b", "main"], env);
    writeFileSync(join(repo, "README.md"), "# CedarPay\n");
    writeFileSync(join(repo, "src", "config", "pagination.js"), "export const DEFAULT_PAGE_SIZE = 25;\n");
    writeFileSync(join(repo, "src", "legacy", "soap-bridge.js"), "export const TIMEOUT = 45000;\n");
    writeFileSync(join(repo, "src", "legacy", "xml-tax-export.js"), "export const ENCODING = 'ISO-8859-1';\n");
    writeFileSync(join(repo, "src", "payouts", "create.js"), "export function createPayout() {}\n");
    runGit(repo, ["add", "."], env);
    runGit(repo, ["commit", "-q", "-m", "Initial CedarPay baseline"], env);
    const baseSha = runGit(repo, ["rev-parse", "HEAD"], env);

    // Simulate later commits where legacy modules were removed and pagination changed.
    rmSync(join(repo, "src", "legacy", "soap-bridge.js"));
    rmSync(join(repo, "src", "legacy", "xml-tax-export.js"));
    writeFileSync(join(repo, "src", "config", "pagination.js"), "export const DEFAULT_PAGE_SIZE = 50;\n");
    runGit(repo, ["add", "-A"], env);
    runGit(repo, ["commit", "-q", "-m", "Remove legacy SOAP/XML modules and raise page size to 50"], env);
    const laterSha = runGit(repo, ["rev-parse", "HEAD"], env);

    // Leave untracked tool folders sitting in worktree (like real life)
    writeFileSync(join(repo, ".tool-cache", "session.json"), '{"active":true}\n');
    writeFileSync(join(repo, "scratch-tool", "state.log"), "noise\n");

    // Seed binding
    const initR = runMental(repo, ["journal", "--title", "Bootstrap", "--resume", "Continue", "--json"], env);
    const initData = JSON.parse(initR.stdout);
    if (!initData.ok) throw new Error(`init failed: ${initR.stdout}`);
    const storeRoot = initData.data.root;

    const { backlogSample } = seedLargeStore(repo, storeRoot, baseSha, laterSha);
    // Reindex fully after seeding
    const reR = runMental(repo, ["reindex", "--json"], env);
    if (reR.status !== 0) throw new Error(`reindex failed: ${reR.stderr || reR.stdout}`);

    // Target #1 & #2: Search (dev set)
    const plainList = SIGNAL_RECORDS.map((s) => ({ id: s.id, q: s.plain, want: [s.path] }));
    const keywordList = SIGNAL_RECORDS.map((s) => ({ id: s.id, q: s.keyword, want: [s.path] }));
    const search = measureSearch(repo, env, plainList, keywordList);

    // Target #3: Backlog
    const backlog = measureBacklog(repo, env, backlogSample);

    // Target #4: Outdated / replaced decisions
    const outdated = measureOutdated(repo, env);

    // Target #5 & #6: Payload sizes
    const statusRaw = runMental(repo, ["status", "--json"], env).stdout;
    const heartbeatRaw = runMental(repo, ["heartbeat", "--json"], env).stdout;
    const parkRaw = runMental(repo, ["park", "--resume", "Check baseline park size — open loops: none", "--json"], env).stdout;

    // Target #7: Claude rule size
    const claudeRule = measureClaudeRuleBytes();

    // Target #8: Wrong links in `why` for old noisy untracked tool folders
    const whyDotTool = JSON.parse(runMental(repo, ["why", ".tool-cache/session.json", "--json"], env).stdout);
    const whyCustomTool = JSON.parse(runMental(repo, ["why", "scratch-tool/state.log", "--json"], env).stdout);
    const whyRealFile = JSON.parse(runMental(repo, ["why", "src/payouts/create.js", "--json"], env).stdout);

    // Guardrails
    const guardrails = opts.skipGuardrails ? null : await measureGuardrails(repo, env, storeRoot, home);

    // Optional held-out scoring (ONLY run when --heldout is passed!)
    let heldout = null;
    if (opts.heldout && existsSync(opts.heldout)) {
      const hFix = JSON.parse(readFileSync(opts.heldout, "utf8"));
      const hHome = mkdtempSync(join(tmpdir(), "mental-heldout-"));
      try {
        const hEnv = makeEnv(hHome);
        const hRepo = join(hHome, "dockpulse");
        mkdirSync(hRepo, { recursive: true });
        runGit(hRepo, ["init", "-q", "-b", "main"], hEnv);
        writeFileSync(join(hRepo, "README.md"), "# DockPulse\n");
        runGit(hRepo, ["add", "."], hEnv);
        runGit(hRepo, ["commit", "-q", "-m", "init"], hEnv);
        const hInit = JSON.parse(runMental(hRepo, ["journal", "--title", "Init", "--resume", "Start", "--json"], hEnv).stdout);
        const hRoot = hInit.data.root;
        for (const rec of hFix.records || []) {
          const { path: rel, body, ...head } = rec;
          writeRec(hRoot, rel, head, body || "");
        }
        runMental(hRepo, ["reindex", "--json"], hEnv);
        heldout = measureSearch(
          hRepo,
          hEnv,
          (hFix.plainQuestions || []).map((q) => ({ id: q.id, q: q.q, want: q.want })),
          (hFix.keywordQuestions || []).map((q) => ({ id: q.id, q: q.q, want: q.want })),
        );
      } finally {
        rmSync(hHome, { recursive: true, force: true });
      }
    }

    const report = {
      ok: true,
      targets: {
        t1_plain_not_in_top5: { value: search.plainNotInTop5, total: search.plainTotal, target: "<= 2", pass: search.plainNotInTop5 <= 2, misses: search.plainMisses },
        t2_keyword_first: { value: search.keywordFirst, total: search.keywordTotal, target: "20 / 20", pass: search.keywordFirst === search.keywordTotal, misses: search.keywordMisses },
        t3_finished_unwarned: { value: backlog.finishedWithNoWarning, total: backlog.sampleSize, target: "<= 1", pass: backlog.finishedWithNoWarning <= 1, followupsWronglyClosed: backlog.followupsWronglyClosed },
        t4_outdated_unflagged: { value: outdated.unflagged, total: outdated.total, target: "0", pass: outdated.unflagged === 0, details: outdated.details },
        t5_status_json_bytes: { value: Buffer.byteLength(statusRaw), target: "<= 30720", pass: Buffer.byteLength(statusRaw) <= 30720 },
        t6_heartbeat_json_bytes: { value: Buffer.byteLength(heartbeatRaw), target: "<= 4096", pass: Buffer.byteLength(heartbeatRaw) <= 4096, parkBytes: Buffer.byteLength(parkRaw) },
        t7_claude_rule_bytes: { value: claudeRule.totalLoadedBytes, target: "<= 2560", pass: claudeRule.totalLoadedBytes <= 2560, ...claudeRule },
        t8_why_wrong_links: {
          dotToolHits: whyDotTool.data?.hits?.length ?? -1,
          customToolHits: whyCustomTool.data?.hits?.length ?? -1,
          realFileHits: whyRealFile.data?.hits?.length ?? -1,
          target: "<= 72 (5x fewer than 361) & realFileHits >= 1",
          pass: (whyDotTool.data?.hits?.length ?? 999) <= 72 && (whyCustomTool.data?.hits?.length ?? 999) <= 72 && (whyRealFile.data?.hits?.length ?? 0) >= 1,
        },
      },
      guardrails,
      ...(heldout ? { heldout } : {}),
    };

    if (opts.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      const t = report.targets;
      const kb = (b) => `${(b / 1024).toFixed(1)} KB`;
      console.log("=== Mental CLI Baseline & Target Report (1,281 invented records) ===");
      console.log(`1. Plain-language NOT in top 5:    ${t.t1_plain_not_in_top5.value} / ${t.t1_plain_not_in_top5.total}  (target <= 2)   ${t.t1_plain_not_in_top5.pass ? "PASS" : "FAIL"}`);
      console.log(`2. Keyword queries #1:             ${t.t2_keyword_first.value} / ${t.t2_keyword_first.total}  (target 20/20)  ${t.t2_keyword_first.pass ? "PASS" : "FAIL"}`);
      console.log(`3. Finished items unwarned:        ${t.t3_finished_unwarned.value} / ${t.t3_finished_unwarned.total}  (target <= 1)   ${t.t3_finished_unwarned.pass ? "PASS" : "FAIL"} (followups wrongly closed: ${t.t3_finished_unwarned.followupsWronglyClosed})`);
      console.log(`4. Outdated decisions unflagged:   ${t.t4_outdated_unflagged.value} / ${t.t4_outdated_unflagged.total}  (target 0)      ${t.t4_outdated_unflagged.pass ? "PASS" : "FAIL"}`);
      console.log(`5. status --json size:             ${kb(t.t5_status_json_bytes.value)} (${t.t5_status_json_bytes.value} B)  (target <= 30 KB) ${t.t5_status_json_bytes.pass ? "PASS" : "FAIL"}`);
      console.log(`6. heartbeat --json size:          ${kb(t.t6_heartbeat_json_bytes.value)} (${t.t6_heartbeat_json_bytes.value} B)  (target <= 4 KB)  ${t.t6_heartbeat_json_bytes.pass ? "PASS" : "FAIL"} (park: ${kb(t.t6_heartbeat_json_bytes.parkBytes)})`);
      console.log(`7. Claude Code rule bytes:         ${kb(t.t7_claude_rule_bytes.value)} (${t.t7_claude_rule_bytes.copies} copies)  (target <= 2.5 KB) ${t.t7_claude_rule_bytes.pass ? "PASS" : "FAIL"}`);
      console.log(`8. why wrong links (.tool/custom): ${t.t8_why_wrong_links.dotToolHits} / ${t.t8_why_wrong_links.customToolHits} (real file: ${t.t8_why_wrong_links.realFileHits})  (target <= 72) ${t.t8_why_wrong_links.pass ? "PASS" : "FAIL"}`);
      if (guardrails) {
        console.log("--- Guardrails ---");
        console.log(`   heartbeat p50:                  ${guardrails.heartbeatP50Ms} ms (<= 430 ms: ${guardrails.heartbeatUnder430ms})`);
        console.log(`   36 parallel commands:           ok=${guardrails.parallel36.ok} (failed=${guardrails.parallel36.failed}, lost=${guardrails.parallel36.lostWrites})`);
        console.log(`   backup/restore byte-identical:  ${guardrails.backupRestoreIdentical}`);
        console.log(`   uninstall keeps records:        ${guardrails.uninstallKeepsRecords}`);
      }
      if (heldout) {
        console.log("--- Held-Out Search Eval ---");
        console.log(`   Plain NOT in top 5: ${heldout.plainNotInTop5} / ${heldout.plainTotal}`);
        console.log(`   Keyword #1:         ${heldout.keywordFirst} / ${heldout.keywordTotal}`);
      }
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

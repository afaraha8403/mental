import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gitEnv, initRepo, mental, tempHome } from "./helpers.mjs";
import { stringifyFrontmatter } from "../bin/lib/okf.mjs";
import { searchBundle } from "../bin/lib/index.mjs";

/**
 * Large invented logistics project ("Northwind Freight", ~360 records) with realistic
 * strict-AND distractors (meeting reviews & logs that mention all words of a plain-language
 * question in passing) so the pre-Theme-C fallback bug fails loudly before the fix.
 */
const SIGNALS = [
  {
    path: "decisions/2026-02-01-idempotency-dispatch-token.md",
    type: "Decision",
    title: "Require idempotency keys on shipment dispatch mutations",
    tags: ["dispatch", "api"],
    body: "POST /v1/dispatches requires an Idempotency-Key header cached in Redis for 24h so network retries never book two trucks for one order.",
    plain: "how do we stop duplicate dispatches when a client retries a request",
    keyword: "Idempotency-Key dispatch",
  },
  {
    path: "decisions/2026-02-10-postgres-advisory-lock-manifest.md",
    type: "Decision",
    title: "Use Postgres advisory locks for nightly customs manifest runs",
    tags: ["customs", "postgres"],
    body: "Workers take pg_try_advisory_lock per depot id before exporting customs manifests so two cron replicas never double-file.",
    plain: "why did we choose advisory locks for nightly customs exports",
    keyword: "advisory locks customs",
  },
  {
    path: "notes/webhook-signature-replay-window.md",
    type: "Note",
    title: "Carrier webhook HMAC signatures expire after 300 seconds",
    tags: ["webhooks", "security"],
    body: "Verify X-Freight-Sig using HMAC-SHA256 over timestamp and raw body. Reject callbacks with clock skew over five minutes.",
    plain: "what is the time tolerance window for verifying carrier webhook signatures",
    keyword: "HMAC 300 seconds",
  },
  {
    path: "decisions/2026-03-04-rate-limit-carrier-bucket.md",
    type: "Decision",
    title: "Throttle carrier label requests with a token bucket at 60 rpm",
    tags: ["api", "ratelimit"],
    body: "Exceeding 60 requests per minute returns HTTP 429 and pauses the queue worker with Retry-After seconds.",
    plain: "how are carrier label API calls rate limited currently",
    keyword: "token bucket 60 rpm",
  },
  {
    path: "notes/local-customs-emulator-port.md",
    type: "Note",
    title: "Local customs sandbox emulator runs on port 5190",
    tags: ["dev", "sandbox"],
    body: "Start the deterministic mock gateway with npm run mock:customs on 127.0.0.1:5190 to avoid clashing with Postgres.",
    plain: "which port does the local customs simulator actually listen on",
    keyword: "customs emulator 5190",
  },
  {
    path: "decisions/2026-03-22-soft-delete-waybill-retention.md",
    type: "Decision",
    title: "Archive deleted waybills for five years for freight audit compliance",
    tags: ["compliance", "retention"],
    body: "Never hard-delete waybill rows. Mark deleted_at and copy documents to encrypted cold storage before purging after 5 years.",
    plain: "how long do we keep removed waybill records before purging them",
    keyword: "waybills five years",
  },
  {
    path: "decisions/2026-04-02-cursor-pagination-shipments.md",
    type: "Decision",
    title: "Use opaque cursor pagination for shipment feed endpoints",
    tags: ["api", "pagination"],
    body: "Offset pagination skipped parcels during burst intake. Encode (created_at, id) as a base64url cursor capped at 100 rows.",
    plain: "why did we move shipment listing endpoints away from offset pagination",
    keyword: "cursor pagination shipments",
  },
  {
    path: "decisions/2026-04-14-dlq-poison-parcel-jobs.md",
    type: "Decision",
    title: "Send failing label jobs to dead-letter queue after five retries",
    tags: ["queue", "retries"],
    body: "Use exponential backoff (5s, 20s, 80s, 320s, 1200s). After the 5th error, move the message to labels_dlq and alert ops.",
    plain: "how many retries happen before a failing background job goes to the dead letter queue",
    keyword: "dead-letter queue five retries",
  },
  {
    path: "decisions/2026-04-28-jwt-short-dashboard-sessions.md",
    type: "Decision",
    title: "Expire dispatcher JWT access tokens after 15 minutes with rotating refresh cookies",
    tags: ["auth", "session"],
    body: "Browser logins receive HttpOnly SameSite=Lax refresh tokens rotated on each renewal; access tokens expire in 15 minutes.",
    plain: "how long do dispatcher login sessions and auth tokens stay valid",
    keyword: "dispatcher JWT 15 minutes",
  },
  {
    path: "notes/csv-manifest-formula-escape.md",
    type: "Note",
    title: "Escape spreadsheet export cells starting with formula prefixes",
    tags: ["export", "security"],
    body: "Prefix shipper notes starting with =, +, -, or @ with a single quote during CSV export to prevent Excel formula injection.",
    plain: "how do we sanitize CSV freight exports against spreadsheet formula injection",
    keyword: "formula prefixes CSV",
  },
  {
    path: "decisions/2026-05-09-expand-contract-schema-deploys.md",
    type: "Decision",
    title: "Roll out database migrations in expand-and-contract deploy phases",
    tags: ["deploy", "migrations"],
    body: "Zero-downtime deploys run N and N+1 concurrently. Add new columns first and only drop old columns in the next release.",
    plain: "how are zero downtime database migrations supposed to be deployed",
    keyword: "expand-and-contract deploy",
  },
  {
    path: "notes/sftp-ed25519-key-rotation.md",
    type: "Note",
    title: "Rotate carrier SFTP Ed25519 SSH keys every 90 days",
    tags: ["security", "sftp"],
    body: "Carrier ops disable SSH credentials older than 95 days. Stage the second public key on day 80 and verify an upload before retiring the old key.",
    plain: "how often do we rotate SSH credentials for the carrier SFTP server",
    keyword: "SFTP Ed25519 90 days",
  },
  {
    path: "decisions/2026-05-21-circuit-breaker-geocoder.md",
    type: "Decision",
    title: "Open geocoder circuit breaker after four consecutive timeouts",
    tags: ["geo", "resilience"],
    body: "If the external address lookup times out 4 times in 30 seconds, open the breaker for 60 seconds and fall back to postal centroids.",
    plain: "what happens when the external address geocoding provider goes down",
    keyword: "geocoder circuit breaker",
  },
  {
    path: "decisions/2026-06-03-read-replica-depot-analytics.md",
    type: "Decision",
    title: "Route depot analytics rollups to the read replica database",
    tags: ["postgres", "reporting"],
    body: "Heavy 90-day transit reports slowed dispatch transactions on primary Postgres. Analytics uses REPLICA_DB_URL with a 15s statement_timeout.",
    plain: "where do heavy dashboard reporting queries run so they do not slow dispatch",
    keyword: "read replica depot analytics",
  },
  {
    path: "decisions/2026-06-12-signed-config-feature-flags.md",
    type: "Decision",
    title: "Ship runtime feature flags in signed JSON config rather than a SaaS SDK",
    tags: ["config", "flags"],
    body: "Third-party flag providers added startup latency. Flags are served as an Ed25519-signed JSON file polled every 30s.",
    plain: "why did we avoid third party feature flag vendors",
    keyword: "signed JSON feature flags",
  },
  {
    path: "decisions/2026-06-24-cutoff-same-day-air-freight.md",
    type: "Decision",
    title: "Same-day air freight cutoff is 15:30 America/Chicago",
    tags: ["air", "schedule"],
    body: "Manifests must reach airport cargo handling by 16:00 Central. Freezing intake at 15:30 leaves 30 minutes for SFTP retries.",
    plain: "when is the daily deadline for submitting same day air cargo batches",
    keyword: "air freight cutoff 15:30",
  },
  {
    path: "notes/pod-photo-upload-size-cap.md",
    type: "Note",
    title: "Proof-of-delivery photo uploads reject files larger than 3 MB",
    tags: ["uploads", "mobile"],
    body: "Driver phones on 3G time out above 3.5 MB. The API rejects attachments over 3 MB and resizes photos to 1600px JPEG.",
    plain: "what is the maximum file size allowed for delivery proof photo uploads",
    keyword: "delivery photo 3 MB",
  },
  {
    path: "decisions/2026-07-04-wal-cross-region-backups.md",
    type: "Decision",
    title: "Stream continuous Postgres WAL backups to two cloud regions",
    tags: ["backup", "postgres"],
    body: "Nightly pg_dump had a 24-hour RPO. Continuous WAL-G archiving replicates snapshots to eu-central-1 for 5-minute recovery.",
    plain: "how do we back up the primary database across regions",
    keyword: "WAL backups two cloud regions",
  },
  {
    path: "decisions/2026-07-15-mqtt-trailer-telemetry.md",
    type: "Decision",
    title: "Use MQTT push streams instead of HTTP polling for trailer GPS beacons",
    tags: ["telemetry", "mqtt"],
    body: "Polling 8,000 trailers every 10 seconds saturated API workers. Brokers push GPS deltas over persistent MQTT connections.",
    plain: "why did we switch trailer location tracking away from polling",
    keyword: "MQTT trailer GPS",
  },
  {
    path: "notes/packing-slip-pdf-fonts.md",
    type: "Note",
    title: "Packing slip PDF worker bundles Noto Sans font files locally",
    tags: ["pdf", "printing"],
    body: "Minimal Linux containers lack system fonts. Bundling assets/fonts/NotoSans.ttf guarantees barcode alignment on thermal printers.",
    plain: "why does packing slip generation bundle its own font files instead of system fonts",
    keyword: "Noto Sans packing slip",
  },
];

function buildLargeProject() {
  const home = tempHome("mental-theme-c-");
  const { root } = initRepo(home);
  const seeded = JSON.parse(mental(home, root, ["journal", "--title", "Seed", "--resume", "Start", "--json"]).stdout);
  const bundle = seeded.data.root;

  const put = (rel, head, body) => {
    const abs = join(bundle, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, stringifyFrontmatter(head, head.type === "Journal" ? `${body}\n` : `# ${head.title}\n\n${body}\n`));
  };

  for (const s of SIGNALS) {
    put(s.path, { type: s.type, title: s.title, status: s.type === "Decision" ? "decided" : "active", tags: s.tags, timestamp: "2026-07-01T10:00:00Z" }, s.body);
  }

  // 60 realistic strict-AND distractors (3 per signal question: decision review, attention item, journal hop)
  for (let i = 0; i < SIGNALS.length; i++) {
    const s = SIGNALS[i];
    const day = String((i % 27) + 1).padStart(2, "0");
    put(
      `decisions/2026-08-${day}-retro-batch-${i}.md`,
      { type: "Decision", title: `Sprint retrospective notes batch ${i}`, status: "decided", tags: ["retro", "ops"], timestamp: `2026-08-${day}T10:00:00Z` },
      `During quarterly review someone asked "${s.plain}?" and we deferred documenting the full answer to the architecture guide.`,
    );
    put(
      `attention/2026-08-${day}-triage-question-${i}.md`,
      { type: "Attention", title: `Follow-up onboarding question ${i}`, status: "open", kind: "thread", tags: ["onboarding"], timestamp: `2026-08-${day}T11:00:00Z` },
      `New engineer asked: ${s.plain}. Point them to the canonical note once found.`,
    );
    put(
      `journal/2026-08-${day}.md`,
      { type: "Journal", title: `2026-08-${day}` },
      `## 14:00 — Standup triage ${i}\nBriefly discussed ${s.plain} in standup; no changes made today.\nResume: Continue sprint ${i} — open loops: none`,
    );
  }

  // 280 background filler records across decisions, attention, and notes
  for (let i = 0; i < 280; i++) {
    const dir = i < 80 ? "decisions" : i < 250 ? "attention" : "notes";
    const type = dir === "decisions" ? "Decision" : dir === "attention" ? "Attention" : "Note";
    const status = dir === "decisions" ? "decided" : dir === "attention" ? (i % 2 === 0 ? "open" : "resolved") : "active";
    put(
      `${dir}/2026-09-${String((i % 27) + 1).padStart(2, "0")}-pad-${String(i).padStart(3, "0")}.md`,
      { type, title: `Depot subsystem routine ${i}`, status, ...(dir === "attention" ? { kind: "verify" } : {}), tags: ["depot", `zone-${i % 9}`], timestamp: "2026-09-10T10:00:00Z" },
      `Standard depot checklist item ${i} for warehouse scanner calibration and shift handover verification.`,
    );
  }

  const re = mental(home, root, ["reindex", "--json"]);
  assert.equal(re.status, 0, re.stderr || re.stdout);
  return { home, root, bundle, id: seeded.data.id };
}

test("C1: plain-language questions find the answering record in top 5 despite strict-AND distractors (<= 2 of 20 missed)", () => {
  const { home, root } = buildLargeProject();
  const misses = [];
  for (const s of SIGNALS) {
    const r = mental(home, root, ["search", s.plain, "--json"]);
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const data = JSON.parse(r.stdout).data;
    const rank = data.hits.findIndex((h) => h.path === s.path);
    if (rank < 0 || rank > 4) {
      misses.push({ q: s.plain, want: s.path, rank, top3: data.hits.slice(0, 3).map((h) => h.path) });
    }
  }
  assert.ok(
    misses.length <= 2,
    `expected <= 2 of 20 plain-language misses, got ${misses.length}:\n${misses.map((m) => `  ${m.q} -> rank=${m.rank} top3=${m.top3.join(", ")}`).join("\n")}`,
  );
});

test("C2: keyword queries keep the exact answering record ranked #1 (20 of 20)", () => {
  const { home, root } = buildLargeProject();
  const misses = [];
  for (const s of SIGNALS) {
    const r = mental(home, root, ["search", s.keyword, "--json"]);
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const data = JSON.parse(r.stdout).data;
    if (data.hits[0]?.path !== s.path) {
      misses.push({ q: s.keyword, want: s.path, got: data.hits[0]?.path ?? null });
    }
  }
  assert.equal(
    misses.length,
    0,
    `expected 20/20 keyword queries #1, missed ${misses.length}:\n${misses.map((m) => `  ${m.q} -> got=${m.got} want=${m.want}`).join("\n")}`,
  );
});

test("C3: unanswerable queries still return no confident hits on a large store", () => {
  const { home, root } = buildLargeProject();
  for (const q of ["kubernetes helm chart values", "graphql schema federation", "swiftui metal shader pipeline"]) {
    const r = mental(home, root, ["search", q, "--json"]);
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const data = JSON.parse(r.stdout).data;
    assert.ok(data.hits.length === 0 || data.partial === true, `${q}: expected empty or partial`);
    assert.ok(data.hits.length <= 1, `${q}: expected <= 1 hit, got ${data.hits.map((h) => h.path).join(", ")}`);
  }
});

test("C4: SQLite FTS5 and file scan backends stay consistent on blended queries (#86)", () => {
  const { home, bundle, id } = buildLargeProject();
  const env = gitEnv(home);
  const q = "advisory locks customs";
  const sql = searchBundle({ root: bundle, id, home, env, q });
  const scan = searchBundle({ root: bundle, q });
  assert.equal(sql.backend, "sqlite");
  assert.equal(scan.backend, "scan");
  assert.equal(sql.hits[0]?.path, "decisions/2026-02-10-postgres-advisory-lock-manifest.md");
  assert.equal(scan.hits[0]?.path, sql.hits[0]?.path);
});

# Add a decision model

Mental works offline without an API key. With the key of an optional decision model, it can find records that a word search misses. It can also find near-duplicates that have different titles, warn about vague drafts, and propose links or tags on its own.

## What gets better with a key

Plain search matches word prefixes. Say Ada recorded a decision titled `"Use idempotency keys for payments"` in `acme/shop`, and later searches for `"duplicate billing"`.

Without a key:

```bash
mental search "duplicate billing"
```

```text
no hits for duplicate billing (sqlite)
```

With a key, the model might return this match:

```bash
mental search "duplicate billing"
```

```text
no exact hits; 1 related via jev (broad read of recent files):
[Decision] Use idempotency keys for payments (decisions/2026-12-26-use-idempotency-keys-for-payments.md)
```

If the provider times out or you reach your budget, daily commands still work without model suggestions. `mental relink`, `mental retag` and `mental extract` also work without a key: they list candidates and [your agent judges them](agents.md#let-your-agent-judge). Only their `--apply` flag needs a key.

## Add a key and pick a provider

Run key commands in your own terminal, not through an agent. MCP refuses `mental option decide`.

| Provider | Flag value | Default model | Extra setting |
| --- | --- | --- | --- |
| TypeSafe | `typesafe` | `jev-latest` | None (default provider) |
| OpenAI | `openai` | `gpt-6-luna` | None |
| Cloudflare | `cloudflare` | `clef` (or `clef-flash`) | Account ID (`mental option decide account <id> --provider cloudflare`) |
| Custom | `custom` | `default` | Endpoint URL (`mental option decide url <url> --provider custom`) |

A custom endpoint must speak the TypeSafe JSON request and response format.

Pipe your key over stdin so it stays out of shell history:

```bash
printf '%s' "$API_KEY" | mental option decide key - --provider typesafe
```

```text
option decide typesafe key saved (****-key). Active provider: typesafe.
```

Saving a key selects that provider if the active provider has no key. Otherwise, switch with `mental option decide provider <name>`. Override a provider's model with `mental option decide model <model> --provider <name>`.

Check status and today's usage. Before the first request, the counts are zero:

```bash
mental option decide
```

```text
decide on: typesafe (key ****-key); today 0 requests, 0 input tokens
  personal notes: allowed (secrets are redacted)
  * typesafe   key ****-key  model jev-latest
```

Keys live in `~/.mental/config.json` (mode `0600` on POSIX). Mental ignores environment variables for decision model keys.

To pause all decision model calls without deleting your keys (and stop the 3-day tip), run `mental option decide off`. Turn calls back on with `mental option decide on`, or delete a stored key with `mental option decide key clear --provider <name>`.

## Cap daily cost and set a fallback

Set a daily input-token limit (UTC day) across all providers:

```bash
mental option decide budget 50000
```

Mental checks recorded usage before each request, so the last request can exceed the limit. If a provider omits usage, Mental estimates input tokens. Remove the limit with `mental option decide budget off`.

To try a second provider when the active provider fails or times out, set a fallback:

```bash
mental option decide fallback cloudflare
```

Clear it with `mental option decide fallback off`. A fallback runs only on errors, never after your daily budget runs out.

Built-in limits apply to every provider:

- Each request times out after 4 seconds (change with `MENTAL_JEV_TIMEOUT_MS`).
- Mental retries once on HTTP 429 or 5xx errors and caches up to 500 answers locally.
- `${XDG_CACHE_HOME:-~/.cache}/mental/jev-usage.json` keeps the last 30 days with usage. It stores counts and the model name, not record text.

## What Mental sends to the provider

Without a key, or with `--plan`, `relink`, `retag`, `extract`, and `distill` send nothing: they print a plan for your agent.

Mental does not scan your source code for the model. Text you put in records, queries, or files passed to `extract` can reach the provider.

| Command | Sent to provider | Returned |
| --- | --- | --- |
| `mental search` (zero hits) | Query plus title, description, and first 500 characters of up to 12 word-similar records (or 24 newest, no journals) | Related hits |
| `mental search --rank` | Query, type, title, and snippet for up to 20 hits when more than one matches | Reordered hits (none dropped) |
| `decide`, `note`, `attention`, `park`, `journal` | Title and up to 500 body characters plus up to 8 similar records. Draft checks use the title, up to 600 characters of description and body combined, and any resume. | Similar-record and draft warnings |
| `mental handoff` | Title, up to 600 body characters, and resume | Draft warnings |
| `mental show` | Type, title, description, and up to 500 body characters for the target and up to 10 related files. A local injection match can trigger a separate check of up to 1,800 characters. | Suggested links and warnings |
| `mental brief` | Branch, up to 12 changed file names, resume, last outcome, and up to 24 titles with kinds and descriptions | Ranked focus list (`--no-rank` skips this request) |
| `mental relink` | The same link fields as `show` for one file or the 5 newest, with up to 10 candidates each | Proposed links (`--apply` writes strong matches under `## Related`) |
| `mental retag` | Tag choices, titles, descriptions, and up to 300 body characters per untagged file (default 40 files, `--limit` 1 to 500) | One proposed tag per file (`--apply` writes it) |
| `mental extract` | Up to 60 lines of 20 to 300 characters from a file up to 256 KB | Proposed attention items and open decisions (`--apply` requires `--tag`) |
| `mental doctor` | Stale items, decisions, last handoff, possible secrets, and untagged or unlinked files (`--offline` skips model checks) | Extra health warnings |

## What stays private and what does not

Read two limits carefully before storing a key.

**Personal records can leave your computer by default.** Run `mental option decide personal off` to keep the records in `~/.mental/` that belong to no project on this computer. This covers every command, also with `--dir`. Run `mental option decide off` to stop all model calls.

**Mental cannot recognize every secret.** Before each request, it replaces common key and token shapes with `[REDACTED]`. It does the same with `.env*` values of 8 or more characters. This covers the current repository and the project that you name with `--project`. A password in a normal sentence can still go out, so never type a secret into a Mental record.

## Where to go next

- [Settings and variables](config.md): `config.json` keys and environment variables.
- [Find what you wrote](search.md): exact search, ranking, and zero-hit recovery.
- [Decisions, notes, loose ends](records.md): local redaction and record structure.

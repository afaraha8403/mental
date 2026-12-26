# Track time on a project

Record working hours next to your Mental journal without a separate timer app. Time tracking starts off for every repository and stays on your computer, never in git and never in Mental Pro sync.

## Turn Track on

Run this command inside a repository that already has a Mental project (after `mental install` or one Mental write):

```bash
mental option track on
```

```text
option track on (2982ec16-db3e-4710-a193-23c45621b847)
```

Track now runs for this project only. To turn Track on for every project, add `--all`. Turning Track on copies the Track skill to your agents and starts no clock.

To measure your active time while an agent works, turn hooks on once:

```bash
mental hooks on
```

Without hooks, Track measures wall time only. See [Hooks](agents/hooks.md) for the editors that send activity events.

## Choose what counts as billable time

By default, billable time equals wall time. To bill the estimate of your active time on this project, switch the billing rule:

```bash
mental option track-billable active
```

```text
option track-billable active (2982ec16-db3e-4710-a193-23c45621b847)
```

Add `--all` to set active time as the default for every project. Run `mental option track-billable wall` to switch back. When an editor sends no hook events, active time stays unknown and billable time falls back to wall time.

## Track a working day

Say Ada investigates duplicate checkout charges in `acme/shop` with `track-billable` set to `active` and hooks on.

### 1. Start a clock

Start a clock before work, or let your agent start one. Set `NO_COLOR=1` for the plain label below. With `--plain` alone, `track start` can still print an emoji.

```bash
mental track start --title-internal "Checkout double charge" --project-name "Acme Shop"
```

```text
[note] started Checkout double charge
```

Calling `mental track start` again refreshes today's clock if it is at most 12 hours old.

### 2. Work and step away

Ada sends a prompt at `0:00`, and the agent finishes at `0:04`. Ada steps away for 20 minutes, returns with a prompt at `0:24`, and the agent finishes at `0:26`.

```mermaid
flowchart LR
  accTitle: Wall, active, and agent-busy time across one 26-minute session
  accDescr: Ada prompts at minute 0, agent finishes at minute 4, Ada returns at minute 24, and agent finishes at minute 26. Wall time is 26 minutes, active time is 11 minutes, and agent-busy time is 6 minutes.
  A[0:00 Ada prompts] --> B[0:04 Agent stops]
  B -->|20m away| C[0:24 Ada returns]
  C --> D[0:26 Agent stops]
```

| Time kind | Value | Why |
| --- | --- | --- |
| Wall | `0:26` | Start at `0:00` to last activity at `0:26` |
| Active | `0:11` | 4m first turn + 5m cap before return prompt + 2m second turn |
| Agent-busy | `0:06` | 4m first turn + 2m second turn |
| Billable | `0:11` | Matches active time (`0:26` under default `wall` mode) |

At minute 25, Ada checks the running clock:

```bash
mental track
```

```text
Checkout double charge  running 32f31bc6  0:25
```

### 3. Stop at handoff

Stop the clock when you hand off, or stop it by hand with `mental track stop`:

```bash
mental handoff \
  --title "Checkout double charge" \
  --body "Traced duplicate charges in checkout retry handler." \
  --resume "Add the idempotency key to POST /charges, then run the checkout tests" \
  --title-external "Checkout payment idempotency" \
  --body-external "Traced duplicate checkout charges and outlined the idempotency fix."
```

`mental handoff`, `mental park`, and `mental journal` try to stop the focused clock before writing the journal entry. If the stop fails, the entry can still succeed. Check `mental track` before leaving.

### 4. Check totals

```bash
mental track report
```

```text
wall 0:26  billable 0:11
```

Pass `--since YYYY-MM-DD --until YYYY-MM-DD` for a date range, or `--all` to include other projects with Track on.

## Export an invoice file for a client

Always pass `--external` for a client file, and write `--out` outside your git repository:

```bash
mental track export --external --project "Acme Shop" \
  --since 2026-12-01 --until 2026-12-31 \
  --out ~/invoices/acme-shop.csv
```

Mental overwrites an existing file without asking. The CSV file holds customer-facing columns only:

```csv
date,title_external,body_external,project_name,started,stopped,wall,billable
2026-12-26,Checkout payment idempotency,Traced duplicate checkout charges and outlined the idempotency fix.,Acme Shop,2026-12-26T15:19:24-05:00,2026-12-26T15:45:24-05:00,0:26,0:11
```

Pass `--format md` for a Markdown table instead of CSV. Track writes no hourly rate, currency, total row, or PDF.

> [!WARNING]
> Without `--external`, `mental track export` writes your private titles and notes (`title_internal`, `body_internal`) and includes running clocks. Never send an internal export to a client.

If a matching stopped entry lacks a customer title or body, `--external` writes no file. The customer title must also differ from the private title.

Copy the full `id` from `mental track report --json`, not the eight characters in `mental track`. Add customer wording, then run the export again:

```bash
mental track amend --id 32f31bc6-d78c-4a96-b9e1-74c69c66928f \
  --title-external "Checkout payment idempotency" \
  --body-external "Traced duplicate checkout charges and outlined the idempotency fix."
```

## Less common cases

### You forgot to stop the clock

The clock becomes stale after more than 2 hours without activity or more than 12 hours since start. Run `mental track stop` before `mental track start` or `mental heartbeat`. Either command can refresh today's clock and add the quiet hours to wall time. Use `mental heartbeat --passive` to check without refreshing it.

### You need to adjust or drop hours

To lower billable time on a stopped entry, run `mental track amend --id <id> --billable 0:10`. Billable time can never exceed wall time. To remove a mistaken clock, run `mental track discard --id <id>`. This sets its times to `0:00` and hides it from reports and exports. You cannot undo it.

### Turn Track off

Stop or discard running clocks first, then run `mental option track off`. Mental refuses to turn Track off while a clock runs. Recorded hours stay in your local database.

## Where to go next

- [Time tracking reference](track-reference.md): clock states, duration math, worked examples, hooks, JSON fields, export columns, and errors.
- [Hooks](agents/hooks.md): how editors send activity events to Mental.
- [Back up and move](backup.md): what backups include and exclude.
- [How sync works](pro/sync.md): what syncs and what stays local.

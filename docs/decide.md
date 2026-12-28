# Decision models

Plain search finds only the words you type. A [decision model](./why.md#decision-model "An optional AI model, with your own key, that improves search and suggestions.") is an optional AI model, with your own key, that finds what plain search misses and suggests links and tags. Mental works fully without it.

## Quick start

Run these commands in your own terminal, not through an AI coding agent (the AI assistant that edits code in your editor or terminal).

```bash
printf '%s' "$KEY" | mental option decide key - --provider typesafe
mental option decide
```

The first command stores the key. `key -` reads the key from stdin, so it stays out of your shell history. The second command prints the status and today's token use. It masks the key.

To turn the model off without removing the key, run `mental option decide off`.

## How it works

### It never blocks you

A decision model suggests links, tags and a ranking. It does not block a write. If the model is down, over budget or not configured, the CLI result is the same one you get with no key.

A request times out after 4 seconds by default. `MENTAL_JEV_TIMEOUT_MS` changes this.

### Agents must not set a key

An agent must never store or change a key. MCP refuses `option decide` and `option jev` for this reason. Only you set a key, in your own terminal.

### Names: decision model and Jev

The command is `mental option decide`. `mental option jev` is the same command. There is no `mental jev` command.

**Jev** is the TypeSafe product name. It is also the name of the older files (`jev.mjs`, `jev-usage.json`). New text says decision model.

### What changes when a key is set

| You run | What the model adds |
| --- | --- |
| `mental search` with zero hits | `data.recovered` from a broader read. `--rank` reorders hits and does not drop any. |
| `journal`, `decide`, `note`, `attention`, `park` | Advisory `data.similar`. The write still lands. |
| `mental show` | `data.suggestedLinks` |
| `mental brief` | Relevance order. `--no-rank` skips it. |
| `mental relink` | The model judges the links instead of your agent. A dry run of links (`supports`, `supersedes`, `contradicts`, `depends_on`, or plain `related`). `--apply` appends high-confidence links under `## Related`. |
| `mental retag` | A dry run of one topic tag for untagged files. `--apply` writes the `tags:` line only. |
| `mental extract <file\|->` | Proposed actions, decisions and concerns. The raw text is not stored. `--apply` needs `--tag`. |
| `mental doctor` | Warn-only checks. `--apply` can write proposed tags and links (`--limit`, default 10). `--offline` skips the model. |

`data.similar` on a [journal](./why.md#journal "A dated Markdown file. Each hop adds one section with what changed and the next step.") entry, a [decision](./why.md#decision "A choice that limits later work, saved with the reason for it."), a [note](./why.md#note "A hard-to-find fact about the repo that saves a future investigation."), an [attention item](./why.md#attention-item "One saved loose end, with a kind and a status (open, later or resolved).") or a [park](./why.md#park "Save your place when something interrupts you.") is a hint only. `mental extract` turns pasted meeting notes into [residue](./why.md#residue "Loose ends that are not finished, such as a concern or a result nobody has checked.").

### Personal notes

Notes in the personal slice are sent like project notes, with credentials redacted. To keep them on your computer:

```bash
mental option decide personal off
```

`mental option decide personal on` allows them again.

### Reminders

With no key, the [heartbeat](./why.md#heartbeat "A quick read of where this repo stands: next step, last outcome, git, open items.") and a zero-hit search may attach `data.jev`. Each surface does this at most once every 3 days. That field is a reminder, not a judgment.

Two ways stop the reminder:

- Run `mental option decide off`. This also mutes the model when a key is stored. `mental option decide on` turns it back on.
- Set `MENTAL_NO_HINTS=1`.

Without a key, `mental relink`, `mental retag` and `mental extract` print a plan that [your agent judges](./agents.md#let-your-agent-judge). Only their `--apply` flag needs a key.

## Reference

### Store and manage a key

Keys live in `~/.mental/config.json` with mode `0600`. Mental does not read `MENTAL_JEV_KEY`, `TYPESAFE_API_KEY` or `MENTAL_JEV_URL`.

```bash
mental option decide
printf '%s' "$KEY" | mental option decide key - --provider typesafe
mental option decide provider openai
mental option decide key clear --provider typesafe
```

`key <KEY>` also works, but the key then shows in your shell history. Prefer stdin.

### Providers

| Provider | Flag | Default model | Also set |
| --- | --- | --- | --- |
| TypeSafe Jev | `typesafe` | `jev-latest` | Key from [typesafe.ai](https://typesafe.ai) |
| OpenAI Decisions | `openai` | `gpt-6-luna` | Key from the OpenAI API keys page |
| Cloudflare Clef | `cloudflare` | `clef` or `clef-flash` | Key and `account <ID>` |
| Custom | `custom` | `default`, at the endpoint you set | `url` and a key |

### Other settings

```bash
mental option decide account <ACCOUNT> --provider cloudflare
mental option decide model clef-flash --provider cloudflare
mental option decide url https://example.test/v1 --provider custom
mental option decide fallback openai
mental option decide fallback off
mental option decide budget 20000
mental option decide budget off
```

- `fallback <provider>` names a second provider. Mental asks it when the first provider fails. A spent budget does not move to the fallback.
- `budget <tokens>` caps the input tokens per day.
- All providers share one spend ledger: `${XDG_CACHE_HOME:-~/.cache}/mental/jev-usage.json`.

| Setting | Default | Change it with |
| --- | --- | --- |
| Request timeout | 4 seconds | `MENTAL_JEV_TIMEOUT_MS` |
| Reminder interval | Once every 3 days per surface | `mental option decide off` or `MENTAL_NO_HINTS=1` |
| `doctor --apply` file limit | 10 | `--limit` |

Each command also has a row in the [CLI reference](./cli.md).

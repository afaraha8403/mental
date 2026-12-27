# Start with Mental in five minutes

Go from nothing to a new agent chat that knows where you left off. By default, Mental keeps your records in Markdown files on your computer, outside git.

You need Node.js 22.13 or newer with npm and `git`.

## 1. Install Mental

Install the command and check that it answers:

```bash
npm i -g @balacode/mental
mental --version
```

```text
0.17.3
```

Run `mental doctor` to set up the agent files in your home folder and check the install. `mental --version` skips setup. For shell installers, editor plugins, or custom setup, see [Install and upgrade](install.md).

## 2. Work as usual

Open your coding agent inside a git repository, such as `acme/shop`, and give it a task:

> Checkout sometimes charges a customer twice. Trace `POST /charges` and decide how to stop duplicate charges.

The Mental skill asks the agent to save decisions, notes and loose ends as you work. Claude Code, Cursor, Codex and OpenCode normally load Mental's instructions at startup. In GitHub Copilot CLI, tell the agent to use Mental when you open the chat.

At the end of its answer, the agent lists what it saved:

> 🧠 **Mental**
> - 🎯 **Decision** › *decided* › Use idempotency keys for payments
> - 🚦 **Attention** › *recorded* › Ask Ben who owns the refund webhook

## 3. Stop

When you are ready to stop, tell your agent:

> Hand off.

The agent saves what it did and the next step. To see it yourself, run `mental` in the repository:

```bash
mental
```

```text
[mental] Add the idempotency key to POST /charges, then run the checkout tests

Now     Investigate checkout double-charge  (15:32)
Git     main (clean)
        89bae0c Add checkout charge endpoint
Hops    0
In the air
  [thread] Ask Ben who owns the refund webhook
Unsettled
  none
Settled
  Use idempotency keys for payments

more · mental doctor · mental search · mental --help
```

- The first line is the next step. The next chat starts there.
- `Now` shows the last journal entry. `Git` shows the current branch and latest commit.
- `In the air` lists the loose ends.
- `Unsettled` and `Settled` are the choices that are still open and the ones you made.

## 4. Open a new chat

Close the chat. Open a new one in the same repository, with the same agent or another one, and ask:

> Where did I leave off?

```mermaid
flowchart LR
  accTitle: How a new chat picks up where the last chat stopped
  accDescr: Chat 1 saves a handoff into Markdown files under ~/.mental. When Chat 2 opens, it reads those files and starts at the next step.
  A[Chat 1 hands off] --> B[~/.mental files]
  B --> C[Chat 2 reads state]
  C --> D[Next step]
```

The agent reads the files and answers, and you explain nothing twice:

> You traced duplicate checkout charges on `main`. You decided to use idempotency keys on `POST /charges`, and Ben still needs to confirm who owns the refund webhook. Next step: add the idempotency key to `POST /charges`, then run the checkout tests. Ready to start?

## Where to go next

- [Install and upgrade](install.md): shell installers, editor plugins, or custom setup.
- [A working day](daily.md): park an interruption, hand off, or switch agents mid-task.
- [How Mental works](concepts.md): the four record types and where files live.
- [Set up sync](pro/start.md): keep records in step across two computers or a team.

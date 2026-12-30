import type { ReactNode } from 'react';
import { Link } from '../router';
import { agentMarks, icons } from '../icons';
import { Badge, CopyBlock, CopyButton, Section } from '../ui';
import { MENTAL_PACKAGE, Tabs } from '../widgets';

/** What a person gives to a coding agent so that it does the three steps. */
export const AGENT_PROMPT = `Set up Mental Pro sync on this computer for the repository I have open.

1. Run "node --version". Mental needs 22.13 or newer. If it is older, stop and tell me.
2. Run "npm i -g ${MENTAL_PACKAGE}", also if Mental is installed already. My notes stay. If npm has no permission to install, do not use sudo. Stop and tell me.
3. Run "mental auth status". If it says that I am logged in, go to step 5.
4. Run "mental auth login --no-open" in the background. It prints a web address and a code, then waits up to 10 minutes. Show me both at once. I approve the code in my browser. Never approve it for me, and never ask me for a password or a token.
5. In the folder of this repository, run "mental sync", then "mental pro status".
6. Tell me in a few lines: the project it linked, "Pro: active" or not, and each error word for word.

Do not run "npm i -g @balacode/mental". That version has no Mental Pro yet. Do not change files in the repository.`;

interface Step {
  title: string;
  done: boolean;
  doneText: string;
  body: ReactNode;
}

function AgentSetup() {
  return (
    <div className="agent-setup">
      <p>Open the repository in your agent and paste this prompt. The agent installs Mental and shows you a code. You approve the code here.</p>
      <ul className="agent-marks" aria-label="Works with">
        {agentMarks.map((a) => (
          <li key={a.name}>
            {a.mark}
            {a.name}
          </li>
        ))}
        <li>Any agent with a terminal</li>
      </ul>
      <pre className="agent-prompt" tabIndex={0} aria-label="Prompt for your agent">
        {AGENT_PROMPT}
      </pre>
      <div className="actions">
        <CopyButton text={AGENT_PROMPT} label="Copy prompt" />
        <Link to="/device" className="btn secondary">
          {icons.key}
          Enter the code
        </Link>
      </div>
    </div>
  );
}

/** The three steps to the first synced note. Shows nothing once they are done. */
export function GetStarted({ computers, synced }: { computers: number; synced: number }) {
  const connected = computers > 0;
  const steps: Step[] = [
    {
      title: 'Install or update Mental',
      // Mental runs on the computer, so a connected computer means it is installed.
      done: connected,
      doneText: 'Mental is installed.',
      body: (
        <>
          <p>Run this in a terminal, also if you have Mental already. It needs Node.js 22.13 or newer, and your notes stay.</p>
          <CopyBlock text={`npm i -g ${MENTAL_PACKAGE}`} label="Copy install command" />
          <p className="muted">It installs from GitHub because Mental Pro is a preview. The npm package does not have it yet.</p>
        </>
      ),
    },
    {
      title: 'Connect this computer',
      done: connected,
      doneText: computers === 1 ? '1 computer is connected.' : `${computers} computers are connected.`,
      body: (
        <>
          <p>Run this in any folder, once for each computer. It shows a code. Enter the code here to connect the computer.</p>
          <CopyBlock text="mental auth login" label="Copy login command" />
          <div className="actions">
            <Link to="/device" className="btn">
              {icons.key}
              Enter the code
            </Link>
          </div>
        </>
      ),
    },
    {
      title: 'Sync a repository',
      done: synced > 0,
      doneText: synced === 1 ? '1 repository is syncing.' : `${synced} repositories are syncing.`,
      body: (
        <>
          <p>In the terminal, go to the folder of the repository first. Then run this, once for each repository. After that, Mental syncs on its own when you or your agent write a note.</p>
          <CopyBlock text="mental sync" label="Copy sync command" />
          <p className="muted">
            Example: <code>cd ~/code/my-app</code>, then <code>mental sync</code>. A folder inside the repository works too.
          </p>
        </>
      ),
    },
  ];
  const current = steps.findIndex((s) => !s.done);
  if (current < 0) return null;
  const checklist = (
    <ol className="checklist">
      {steps.map((s, i) => (
        <li key={s.title} className={s.done ? 'done' : i === current ? 'current' : undefined}>
          <span className="check-mark" aria-hidden="true">
            {s.done ? '✓' : i + 1}
          </span>
          <div>
            <h3>
              {s.title} {s.done && <Badge tone="ok">Done</Badge>}
            </h3>
            {s.done ? <p className="muted">{s.doneText}</p> : s.body}
          </div>
        </li>
      ))}
    </ol>
  );
  return (
    <Section title="Get started" icon={icons.terminal} description={`${steps.filter((s) => s.done).length} of ${steps.length} steps done.`}>
      <Tabs
        label="How to set up"
        tabs={[
          { id: 'agent', label: 'With your agent', content: <AgentSetup /> },
          { id: 'manual', label: 'By hand', content: checklist },
        ]}
      />
    </Section>
  );
}

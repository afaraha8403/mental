import type { ReactNode } from 'react';
import { Link } from '../router';
import { Badge, CopyBlock, Section } from '../ui';
import { MENTAL_PACKAGE } from '../widgets';

interface Step {
  title: string;
  done: boolean;
  doneText: string;
  body: ReactNode;
}

/** The three steps to the first synced note. Shows nothing once they are done. */
export function GetStarted({ computers, synced }: { computers: number; synced: number }) {
  const connected = computers > 0;
  const steps: Step[] = [
    {
      title: 'Install Mental',
      // Mental runs on the computer, so a connected computer means it is installed.
      done: connected,
      doneText: 'Mental is installed.',
      body: (
        <>
          <p>Mental is a command-line tool. It needs Node.js 22.13 or newer. Run this in a terminal, also if you have Mental from npm: that version has no Mental Pro yet.</p>
          <CopyBlock text={`npm i -g ${MENTAL_PACKAGE}`} label="Copy install command" />
        </>
      ),
    },
    {
      title: 'Connect this computer',
      done: connected,
      doneText: computers === 1 ? '1 computer is connected.' : `${computers} computers are connected.`,
      body: (
        <>
          <p>Run this in a repository. It shows a code. Enter the code here to connect the computer.</p>
          <CopyBlock text="mental login" label="Copy login command" />
          <div className="actions">
            <Link to="/device" className="btn">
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
          <p>Run this in the repository you want to sync. Its notes then show up here and on your other computers.</p>
          <CopyBlock text="mental sync" label="Copy sync command" />
        </>
      ),
    },
  ];
  const current = steps.findIndex((s) => !s.done);
  if (current < 0) return null;
  return (
    <Section title="Get started" description={`${steps.filter((s) => s.done).length} of ${steps.length} steps done.`}>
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
    </Section>
  );
}

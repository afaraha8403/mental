import type { ReactNode } from 'react';
import { api } from '../api';
import { useLoad } from '../hooks';
import { Link } from '../router';
import { useSession } from '../session';
import { Badge, CopyBlock, LoadError, PageHeader, Section } from '../ui';
import { RequestAccess } from '../widgets';

/** What the account has done so far, counted from the API. */
export interface Progress {
  devices: number;
  projects: number;
  teams: number;
  /** A team with another active member or a pending invite. */
  teamInvited: boolean;
}

/** Reads the four counts the checklist needs. Team pages are read one by one: the list does not carry members. */
export async function loadProgress(): Promise<Progress> {
  const [{ devices }, { projects }, { teams }] = await Promise.all([api.devices(), api.projects(), api.teams()]);
  const details = await Promise.all(teams.map((t) => api.team(t.id)));
  return {
    devices: devices.filter((d) => d.revoked_at === null).length,
    projects: projects.length,
    teams: teams.length,
    teamInvited: details.some((d) => d.members.filter((m) => m.status === 'active').length > 1 || (d.invites ?? []).some((i) => i.status === 'pending')),
  };
}

interface Step {
  id: string;
  title: string;
  done: boolean;
  doneText: string;
  body: ReactNode;
}

function steps(p: Progress): Step[] {
  const connected = p.devices > 0;
  return [
    {
      id: 'install',
      title: 'Install Mental',
      // Mental runs on the computer, so a connected computer means it is installed.
      done: connected,
      doneText: 'Mental is installed.',
      body: (
        <>
          <p>Mental is a command-line tool. It needs Node.js 22.13 or newer. Run this in a terminal:</p>
          <CopyBlock text="npm i -g @balacode/mental" label="Copy install command" />
        </>
      ),
    },
    {
      id: 'connect',
      title: 'Connect this computer',
      done: connected,
      doneText: p.devices === 1 ? '1 computer is connected.' : `${p.devices} computers are connected.`,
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
      id: 'sync',
      title: 'Sync a repository',
      done: p.projects > 0,
      doneText: p.projects === 1 ? '1 project is syncing.' : `${p.projects} projects are syncing.`,
      body: (
        <>
          <p>Run this in the repository you want to sync. Its notes then show up on your other computers.</p>
          <CopyBlock text="mental sync" label="Copy sync command" />
        </>
      ),
    },
    {
      id: 'team',
      title: 'Invite your team',
      done: p.teamInvited,
      doneText: 'Your team has been invited.',
      body: (
        <>
          <p>Create a team, then invite teammates by email. They get the same notes for the projects you share.</p>
          <div className="actions">
            <Link to="/teams" className="btn secondary">
              Go to Teams
            </Link>
          </div>
        </>
      ),
    },
  ];
}

function Checklist({ list }: { list: Step[] }) {
  const current = list.findIndex((s) => !s.done);
  return (
    <ol className="checklist">
      {list.map((s, i) => (
        <li key={s.id} className={s.done ? 'done' : i === current ? 'current' : undefined}>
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
}

function QuickLinks({ p }: { p: Progress }) {
  return (
    <Section title="You are all set" description="Mental is installed, a computer is connected, a repository is syncing and your team has been invited.">
      <ul className="cards">
        <li className="item">
          <h3>
            <Link to="/projects">Projects</Link>
          </h3>
          <p className="muted">{p.projects === 1 ? '1 project' : `${p.projects} projects`}</p>
        </li>
        <li className="item">
          <h3>
            <Link to="/teams">Teams</Link>
          </h3>
          <p className="muted">{p.teams === 1 ? '1 team' : `${p.teams} teams`}</p>
        </li>
        <li className="item">
          <h3>
            <Link to="/devices">Devices</Link>
          </h3>
          <p className="muted">{p.devices === 1 ? '1 computer' : `${p.devices} computers`}</p>
        </li>
      </ul>
    </Section>
  );
}

/** The signed-in start page: what Pro does, the Get started checklist and, once it is done, quick links. */
export function HomePage() {
  const { state } = useSession();
  const [load, reload] = useLoad(loadProgress, 'We could not load your progress. Try again in a moment.');
  if (state.status !== 'in') return null;
  const { pro, access_request: request, team_pro: teamPro } = state.me;

  return (
    <div className="page">
      <PageHeader title="Home" description="Mental Pro keeps your Mental notes in sync between your computers and your team." />
      {pro.state !== 'active' && teamPro.length === 0 && (
        <Section
          title="Mental Pro is not active yet"
          description="Pro unlocks syncing your notes between your computers and sharing projects with a team. Ask for access and the maintainer will turn it on."
        >
          <RequestAccess request={request} />
        </Section>
      )}
      {load.status === 'loading' && <p role="status">Loading your progress…</p>}
      {load.status === 'error' && <LoadError message={load.message} onRetry={reload} />}
      {load.status === 'ready' &&
        (() => {
          const list = steps(load.data);
          const finished = list.every((s) => s.done);
          return finished ? (
            <QuickLinks p={load.data} />
          ) : (
            <Section title="Get started" description={`${list.filter((s) => s.done).length} of ${list.length} steps done.`}>
              <Checklist list={list} />
            </Section>
          );
        })()}
    </div>
  );
}

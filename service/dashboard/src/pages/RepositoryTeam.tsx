import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { api, ApiError, type NotePage, type OwnNote, type Repository, type TeamPerson, type TeamSync } from '../api';
import { describeError, formatAgo, formatDate, formatTime, useAction, useLoad } from '../hooks';
import { emoji } from '../emoji';
import { icons } from '../icons';
import { KindIcon, NoteTime, noteTitle, SharingBadge, Via } from '../notes';
import { Avatar } from '../people';
import { useRouter } from '../router';
import { Badge, CopyBlock, Dialog, LiveNotice, LoadError, Notice, Section, Skeleton } from '../ui';
import { githubStartUrl } from './Auth';

const REFUSED: Record<string, string> = {
  team_no_access: 'Team sync needs write access to this repository on GitHub, and the Mental app on it. GitHub says that one of them is missing.',
  team_suspended: 'The owner of this repository suspended the Mental app, so team sync is paused. Your own notes are not affected.',
  team_no_plan: 'This repository has no plan. Team sync needs one.',
  team_read_only: 'The plan of this repository ended. Its team notes are read-only.',
  team_archived: 'This repository is archived on GitHub, so its team notes are read-only.',
  team_frozen: 'Team sync is stopped for this repository.',
  team_removed: 'An admin removed you from this team sync.',
  team_off: 'Team sync was turned off in the meantime.',
  team_not_joined: 'You are not in this team sync any more.',
  team_unavailable: 'GitHub did not answer. Try again in a minute.',
  team_full: 'This team sync is full. At most 50 people can join it.',
  admin_required: 'Only an admin of the repository can do this.',
};

const explain = (fallback: string) => (e: unknown) => (e instanceof ApiError && REFUSED[e.code]) || describeError(e, fallback);

/** Why a shared note has not reached the team yet, after "because". */
const WAITING: Record<string, string> = {
  team_space_full: 'the team space is full',
  read_only: 'the plan of this repository ended',
  no_plan: 'this repository has no plan',
  archived: 'the repository is archived',
  no_access: 'you cannot push to the repository any more',
  frozen: 'team sync is stopped',
  suspended: 'the Mental app is suspended',
  sign_in: 'the organization asks for a new single sign-on',
  sign_in_again: 'your GitHub sign-in ended',
};

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function Failed({ error }: { error: string }) {
  if (!error) return null;
  return (
    <p role="alert" className="error">
      {error}
    </p>
  );
}

interface Choice {
  label: string;
  hint: string;
}

/** A dialog that asks what happens to notes: the first choice keeps them, the second one deletes them. */
function KeepOrDelete({
  title,
  children,
  keep,
  erase,
  confirm,
  icon,
  onConfirm,
  onClose,
}: {
  title: string;
  children: ReactNode;
  keep: Choice;
  erase: Choice;
  confirm: string;
  /** The sign of `confirm`. */
  icon: ReactNode;
  onConfirm: (erase: boolean) => Promise<unknown>;
  onClose: () => void;
}) {
  const [erasing, setErasing] = useState(false);
  const { busy, error, run } = useAction();
  const name = useId();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (await run(() => onConfirm(erasing), explain('That did not work. Try again.'))) onClose();
  }

  return (
    <Dialog open title={title} onClose={onClose}>
      <form onSubmit={submit}>
        {children}
        <fieldset className="choice">
          <legend>What happens to the notes?</legend>
          {[keep, erase].map((c, i) => (
            <label key={c.label} className="radio detailed">
              <input type="radio" name={name} checked={erasing === (i === 1)} onChange={() => setErasing(i === 1)} />
              <span>
                <strong>{c.label}</strong>
                <span className="row-sub">{c.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <Failed error={error} />
        <div className="btn-group">
          <button type="submit" className="btn danger" disabled={busy}>
            {icon}
            {busy ? 'Working…' : confirm}
          </button>
          <button type="button" className="btn secondary" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </Dialog>
  );
}

interface Part {
  id: string;
  name: string;
  team: TeamSync;
  /** Reads everything again and announces `message`. `next`: the page also says what to do on each computer. */
  onDone: (message: string, next?: boolean) => void;
}

/** A button for one action, with its error below it. */
function Act({ label, icon, busyLabel, action, onDone }: { label: string; icon: ReactNode; busyLabel: string; action: () => Promise<unknown>; onDone: () => void }) {
  const { busy, error, run } = useAction();
  return (
    <>
      <Failed error={error} />
      <div className="actions">
        <button type="button" className="btn" disabled={busy} onClick={() => void run(action, explain('That did not work. Try again.')).then((ok) => ok && onDone())}>
          {icon}
          {busy ? busyLabel : label}
        </button>
      </div>
    </>
  );
}

function TurnOn({ id, name, team, onDone }: Part) {
  const admin = team.permission === 'admin';
  const off = team.disabled;
  const why = team.admin_lock && !admin ? 'An admin turned team sync off. Only an admin can turn it on again.' : team.archived ? REFUSED.team_archived : null;
  return (
    <Section title="Team sync is off" icon={emoji.team} description="With team sync, the people who work on this repository read each other’s Mental notes, and their agents know who works on what.">
      {off && (
        <p>
          {off.by ?? 'Someone'} turned it off on {formatDate(off.at)}.
        </p>
      )}
      {why ? (
        <p>{why}</p>
      ) : !team.plan.active ? (
        <p>Team sync needs a plan for this repository. During the preview, ask the maintainer of Mental to add {name}. A plan of your own covers only your own sync.</p>
      ) : (
        <>
          <p>Turning it on shares nobody’s notes. Everyone who can push to {name} can then join, each person for themselves.</p>
          <Act label="Turn on team sync" icon={icons.power} busyLabel="Turning on…" action={() => api.turnTeamOn(id)} onDone={() => onDone(team.people.some((p) => p.status === 'joined') ? 'Team sync is on again. Everyone who had joined is still in it.' : 'Team sync is on. Nobody has joined yet, also not you.')} />
        </>
      )}
    </Section>
  );
}

function Join({ id, name, team, onDone }: Part) {
  return (
    <Section title="Join team sync" icon={emoji.team} description={`${team.enabled?.by ?? 'Someone'} turned on team sync for ${name}. You decide for yourself whether you join.`}>
      <div className="columns">
        <div>
          <h3>What the team gets</h3>
          <ul className="bullets">
            <li>Journal entries, decisions, attention items and notes that you write in this repository from now on</li>
            <li>What you work on now: your branch, the files you changed and your focus</li>
            <li>Your GitHub name with each of them</li>
          </ul>
        </div>
        <div>
          <h3>What stays with you</h3>
          <ul className="bullets">
            <li>Everything you wrote before you join. You can share single notes afterwards</li>
            <li>What you mark private, concerns, directions, and your status</li>
            <li>Your other repositories and your personal project</li>
          </ul>
        </div>
      </div>
      <p>Everyone who joined and can push to {name} reads what you share. You can leave at any time and take your notes back, but a teammate can have copied them by then.</p>
      {team.plan.active || team.plan.grace_until ? (
        <Act label="Join team sync" icon={icons.userPlus} busyLabel="Joining…" action={() => api.joinTeam(id)} onDone={() => onDone('You joined. One step is left: sync your computers.', true)} />
      ) : (
        <p>{REFUSED.team_no_plan}</p>
      )}
    </Section>
  );
}

function Standing({ team, synced, fresh }: { team: TeamSync; synced: boolean; fresh: boolean }) {
  const me = team.people.find((p) => p.me);
  const { copies = 0, withdrawals = 0, reason = null } = team.waiting ?? {};
  const asks = fresh || !synced || (reason !== null && copies + withdrawals > 0);
  if (!asks) return null;
  const because = reason && WAITING[reason] ? `, because ${WAITING[reason]}` : '';
  return (
    <Section title="You are in this team sync" icon={emoji.sync} description={me && `You joined on ${formatDate(me.joined_at)}. The team gets what you write here since then.`}>
      {(fresh || !synced) && (
        <>
          <p>
            {synced
              ? 'Run this in the repository on each of your computers. A computer shares only what you write after it knows that you joined.'
              : 'You have not synced this repository yet. Run this in it on your computer. It then sends your notes and gets those of the team.'}
          </p>
          <CopyBlock text="mental sync" label="Copy sync command" />
        </>
      )}
      {reason && copies > 0 && (
        <Notice>
          {count(copies, 'note waits', 'notes wait')} to be shared{because}. Mental tries again by itself.
        </Notice>
      )}
      {reason && withdrawals > 0 && (
        <Notice>
          {count(withdrawals, 'note waits', 'notes wait')} to be removed from the team. Mental tries again by itself.
        </Notice>
      )}
    </Section>
  );
}

/** Lists what the person wrote before they joined, and shares the ones they tick. */
function OlderNotes({ id, project, onDone }: { id: string; project: string; onDone: (message: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Section title="Share older notes" icon={emoji.notes} description="Notes from before you joined are not shared. If some of them help the team, pick them here.">
      {open ? (
        <OlderList id={id} project={project} onDone={onDone} />
      ) : (
        <button type="button" className="btn secondary" onClick={() => setOpen(true)}>
          {icons.chevronDown}
          Show my older notes
        </button>
      )}
    </Section>
  );
}

const STAYS_PRIVATE = 'Not listed, because they stay private: notes marked private, concerns, directions, and notes that name who said something.';

/** The notes that can still be shared, page by page. */
function useOlderNotes(project: string) {
  const [load, reload] = useLoad(() => api.olderNotes(project), 'We could not load your older notes.');
  const [older, setOlder] = useState<NotePage<OwnNote> | null>(null);
  const more = useAction();
  const notes = load.status === 'ready' ? [...load.data.notes, ...(older?.notes ?? [])] : [];
  const next = older ? older.next : load.status === 'ready' ? load.data.next : null;
  return {
    load,
    notes,
    next,
    more,
    showMore: () =>
      more.run(async () => {
        const page = await api.olderNotes(project, next!);
        setOlder({ notes: [...(older?.notes ?? []), ...page.notes], next: page.next });
      }, 'We could not load more notes. Try again.'),
    reload: () => {
      setOlder(null);
      reload();
    },
  };
}

function OlderList({ id, project, onDone }: { id: string; project: string; onDone: (message: string) => void }) {
  const pages = useOlderNotes(project);
  const list = useRef<HTMLUListElement>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const { busy, error, run } = useAction();
  const base = useId();
  if (pages.load.status === 'loading') return <Skeleton label="Loading notes…" rows={3} />;
  if (pages.load.status === 'error') return <LoadError message={pages.load.message} onRetry={pages.reload} />;
  if (pages.notes.length === 0) return <p>There is nothing left to share. {STAYS_PRIVATE}</p>;
  const all = picked.size === pages.notes.length;

  function toggle(key: string) {
    const next = new Set(picked);
    if (!next.delete(key)) next.add(key);
    setPicked(next);
  }

  async function share() {
    let shared = 0;
    const keys = [...picked];
    const ok = await run(async () => {
      // The server takes at most 500 in one call.
      for (let i = 0; i < keys.length; i += 500) shared += (await api.shareNotes(id, keys.slice(i, i + 500))).shared.length;
    }, explain('We could not share them. Try again.'));
    if (!ok) return;
    setPicked(new Set());
    pages.reload();
    onDone(`${count(shared, 'note is', 'notes are')} shared with the team now.`);
  }

  return (
    <div className="stack">
      <Notice>
        Your team reads the whole text of what you share. This list shows only the first words, so open a note under Notes before you share it. Look for money, hours, clients and people. You can take a note back later, but a teammate can have copied it by then.
      </Notice>
      <p className="muted">{STAYS_PRIVATE}</p>
      <div className="check">
        <input type="checkbox" id={`${base}-all`} checked={all} onChange={() => setPicked(new Set(all ? [] : pages.notes.map((n) => n.key)))} />
        <label htmlFor={`${base}-all`}>Pick all {pages.notes.length} shown</label>
      </div>
      <ul className="rows" aria-label="Older notes" ref={list}>
        {pages.notes.map((n, i) => (
          <li key={n.key} tabIndex={-1} className="row-whole">
            <label className="row-pick" htmlFor={`${base}-${i}`}>
              <input type="checkbox" id={`${base}-${i}`} checked={picked.has(n.key)} onChange={() => toggle(n.key)} />
              <KindIcon kind={n.kind} label />
              <span className="row-main">
                <span className="row-title">{noteTitle(n)}</span>
                {n.excerpt && <span className="note-excerpt">{n.excerpt}</span>}
                <span className="row-sub">
                  <NoteTime note={n} style="full" />
                </span>
              </span>
              {n.sharing === 'earlier' && (
                <span className="row-badges">
                  <SharingBadge sharing={n.sharing} />
                </span>
              )}
            </label>
          </li>
        ))}
      </ul>
      <Failed error={pages.more.error} />
      {pages.next !== null && (
        <div className="actions">
          <button
            type="button"
            className="btn secondary"
            disabled={pages.more.busy}
            onClick={() => {
              const at = pages.notes.length;
              // The button goes away with the last page, so the focus moves to the first note that came.
              void pages.showMore().then((ok) => ok && requestAnimationFrame(() => (list.current?.children[at] as HTMLElement | undefined)?.focus()));
            }}
          >
            {icons.chevronDown}
            {pages.more.busy ? 'Loading…' : 'Show more'}
          </button>
        </div>
      )}
      <Failed error={error} />
      <div className="actions">
        <button type="button" className="btn" disabled={busy || picked.size === 0} onClick={() => void share()}>
          {icons.share}
          {busy ? 'Sharing…' : picked.size === 0 ? 'Share with the team' : `Share ${count(picked.size, 'note', 'notes')} with the team`}
        </button>
      </div>
    </div>
  );
}

function Leave({ id, name, onDone }: { id: string; name: string; onDone: (message: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="team-exit">
      <div>
        <h3>Leave team sync</h3>
        <p className="row-sub">Your new notes are no longer shared, and your computers delete the notes of the others. Your own notes stay with you.</p>
      </div>
      <button type="button" className="btn secondary" onClick={() => setOpen(true)}>
        {icons.signOut}
        Leave team sync
      </button>
      {open && (
        <KeepOrDelete
          title="Leave team sync"
          keep={{ label: 'Leave them with the team', hint: 'The team keeps the notes you shared, with your name.' }}
          erase={{ label: 'Take them back', hint: 'They are removed from the team, and from each teammate’s computer with its next sync.' }}
          confirm="Leave"
          icon={icons.signOut}
          onConfirm={async (withdraw) => {
            await api.leaveTeamSync(id, withdraw);
            onDone(withdraw ? 'You left, and your notes are removed from the team.' : 'You left. The notes you shared stay with the team.');
          }}
          onClose={() => setOpen(false)}
        >
          <p>You stop sharing notes of {name} with the team. You can join again later.</p>
        </KeepOrDelete>
      )}
    </div>
  );
}

/** Removes the notes that a person left in a team sync. `leaves`: they can still be in it, and this ends that, too. */
function TakeBack({ id, leaves = false, onDone }: { id: string; leaves?: boolean; onDone: (message: string) => void }) {
  return (
    <Section title="Notes you shared before" description={`Notes that you shared in this team sync can still be with the team. You can take them back at any time.${leaves ? ' If you are still in the team sync, you also leave it.' : ''}`}>
      <Act label="Take my notes back" icon={icons.undo} busyLabel="Taking back…" action={() => api.leaveTeamSync(id, true)} onDone={() => onDone('The team has none of your notes now.')} />
    </Section>
  );
}

const personName = (p: TeamPerson) => p.name ?? p.login ?? 'Someone';

function People({ id, name, team, onDone }: Part) {
  const [removing, setRemoving] = useState<TeamPerson | null>(null);
  const back = useAction();
  const admin = team.permission === 'admin';
  const me = team.status === 'joined' ? team.people.find((p) => p.me) : undefined;
  if (team.people.length === 0) return null;
  return (
    <Section title="People" icon={emoji.team} description={`${me ? `You joined on ${formatDate(me.joined_at)}. The team gets what you write here since then. ` : ''}Everyone who can push to ${name} can join.`}>
      <ul className="rows" aria-label="People">
        {team.people.map((p) => (
          <li key={p.id}>
            <Avatar src={p.avatar} name={personName(p)} size={40} />
            <span className="row-main">
              <span className="row-title">{personName(p)}</span>
              {p.working?.text && <span className="work-text">{p.working.text}</span>}
              <span className="row-sub person-meta">
                {p.working && (
                  <>
                    {p.working.branch && (
                      <span>
                        {icons.branch}
                        <span className="mono">{p.working.branch}</span>
                      </span>
                    )}
                    {p.working.via && <Via via={p.working.via} />}
                    <time dateTime={new Date(p.working.at).toISOString()}>{formatAgo(p.working.at)}</time>
                  </>
                )}
                {p.login && p.login !== personName(p) && <span>{p.login} on GitHub</span>}
                <span>{p.status === 'removed' ? 'Cannot join again until an admin allows it' : `Joined ${formatDate(p.joined_at)}`}</span>
              </span>
            </span>
            {(p.me || p.status === 'removed') && (
              <span className="row-badges">
                {p.me && <Badge>You</Badge>}
                {p.status === 'removed' && <Badge tone="danger">Removed</Badge>}
              </span>
            )}
            {admin && !p.me && (
              <span className="row-actions">
                {p.status === 'removed' ? (
                  <button
                    type="button"
                    className="btn secondary"
                    disabled={back.busy}
                    aria-label={`Let ${personName(p)} join again`}
                    onClick={() => void back.run(() => api.letBack(id, p.id), explain('That did not work. Try again.')).then((ok) => ok && onDone(`${personName(p)} can join again.`))}
                  >
                    {icons.userPlus}
                    Let join again
                  </button>
                ) : (
                  <button type="button" className="btn secondary" aria-label={`Remove ${personName(p)}`} onClick={() => setRemoving(p)}>
                    {icons.userMinus}
                    Remove
                  </button>
                )}
              </span>
            )}
          </li>
        ))}
      </ul>
      <Failed error={back.error} />
      {removing && (
        <KeepOrDelete
          title={`Remove ${personName(removing)}`}
          keep={{ label: 'Keep them for the team', hint: 'The notes stay, with the name of the person.' }}
          erase={{ label: 'Delete them for the team', hint: 'They are removed from the team. The person keeps their own notes.' }}
          confirm="Remove"
          icon={icons.userMinus}
          onConfirm={async (erase) => {
            await api.removePerson(id, removing.id, erase);
            onDone(`${personName(removing)} is removed from this team sync.`);
          }}
          onClose={() => setRemoving(null)}
        >
          <p>
            {personName(removing)} no longer reads or shares notes of {name}, and cannot join again until an admin allows it. The access on GitHub does not change.
          </p>
        </KeepOrDelete>
      )}
    </Section>
  );
}

function TurnOff({ id, name, onDone }: Part) {
  const [open, setOpen] = useState(false);
  return (
    <div className="team-exit">
      <div>
        <h3>Turn off for everyone</h3>
        <p className="row-sub">Nobody shares or reads notes of the team any more. Each person keeps their own notes and their own sync.</p>
      </div>
      <button type="button" className="btn secondary" onClick={() => setOpen(true)}>
        {icons.power}
        Turn off team sync
      </button>
      {open && (
        <KeepOrDelete
          title="Turn off team sync"
          keep={{ label: 'Keep them on the server', hint: 'When an admin turns it on again, everyone is still in it.' }}
          erase={{ label: 'Delete the notes of the team', hint: 'It cannot be undone. Everyone must join again.' }}
          confirm="Turn off"
          icon={icons.power}
          onConfirm={async (erase) => {
            await api.turnTeamOff(id, erase);
            onDone(erase ? 'Team sync is off, and the notes of the team are deleted.' : 'Team sync is off.');
          }}
          onClose={() => setOpen(false)}
        >
          <p>This stops team sync of {name} for everyone. Their computers delete the notes of the others with the next sync. Only an admin can turn it on again.</p>
        </KeepOrDelete>
      )}
    </div>
  );
}

/** After a change of owner: an admin says that team sync goes on. */
function NewOwner({ id, team, onDone }: Part) {
  const [empty, setEmpty] = useState(false);
  const { busy, error, run } = useAction();

  async function confirm() {
    let known = true;
    const ok = await run(
      () =>
        api.confirmOwner(id, empty).catch((e: unknown) => {
          if (!(e instanceof ApiError && e.code === 'start_empty')) throw e;
          known = false;
        }),
      explain('That did not work. Try again.'),
    );
    if (!known) setEmpty(true);
    else if (ok) onDone(!team.on ? 'Done. You can turn on team sync again now.' : empty ? 'Team sync continues with an empty team space.' : 'Team sync continues.');
  }

  if (team.permission !== 'admin')
    return (
      <Section title="Waiting for an admin">
        <p>An admin of the repository can continue team sync on this page. Until then nobody shares or reads notes of the team.</p>
      </Section>
    );
  return (
    <Section title={empty ? 'Start with an empty team space' : 'Continue with the new owner'}>
      <p role={empty ? 'status' : undefined}>
        {empty
          ? 'You were not in this team sync before, so you cannot take over its notes: people wrote them for the owner before. If you continue, they are deleted and everyone joins again. Each person keeps their own notes.'
          : 'Check on GitHub who can push to this repository now. If you continue, they can join and read the notes of the team.'}
      </p>
      <Failed error={error} />
      <div className="actions">
        <button type="button" className={empty ? 'btn danger' : 'btn'} disabled={busy} onClick={() => void confirm()}>
          {empty ? icons.trash : icons.check}
          {busy ? 'Working…' : empty ? 'Delete the old team notes and continue' : 'Continue team sync'}
        </button>
      </div>
    </Section>
  );
}

/** Why the viewer cannot see the team sync, with the way out. */
function Refused({ code, url }: { code: string; url: string | null }) {
  const { path } = useRouter();
  return (
    <Section title="You cannot use team sync here now">
      {code === 'team_sign_in_again' ? (
        <p>
          Your GitHub sign-in ended. <a href={githubStartUrl(path)}>Sign in with GitHub again</a>
        </p>
      ) : code === 'team_sign_in' ? (
        <p>
          The organization asks for a new single sign-on session. {url && <a href={url}>Sign in to it on GitHub</a>}
        </p>
      ) : (
        <p>{REFUSED[code] ?? 'Team sync is not available for this repository.'}</p>
      )}
    </Section>
  );
}

/** The team sync of a repository: turn it on, join, see who is in it, leave. `onChange` reads the repository again. */
export function TeamTab({ repository: r, install, onChange }: { repository: Repository; install: ReactNode; onChange: () => void }) {
  const [message, setMessage] = useState('');
  const [fresh, setFresh] = useState(false);
  const [load, reload] = useLoad(async (): Promise<{ team: TeamSync } | { code: string; url: string | null } | null> => {
    if (r.id === null) return null;
    try {
      return { team: await api.teamSync(r.id) };
    } catch (e) {
      if (!(e instanceof ApiError) || !e.code.startsWith('team_') || e.code === 'team_unavailable') throw e;
      return { code: e.code, url: typeof e.extra.url === 'string' ? e.extra.url : null };
    }
  }, 'We could not load the team sync of this repository.');

  function onDone(text: string, next = false) {
    setMessage(text);
    setFresh(next);
    reload();
    onChange();
  }

  if (load.status === 'loading') return <Skeleton label="Loading team sync…" />;
  if (load.status === 'error') return <LoadError message={load.message} onRetry={reload} />;
  if (load.data === null)
    return (
      <div className="stack">
        <LiveNotice message={message} />
        {r.app === null ? (
          <Section title="Team sync needs a repository on GitHub">
            <p>This project is not one, so its notes stay yours alone.</p>
          </Section>
        ) : (
          <Section title="Team sync needs the Mental app">{install}</Section>
        )}
        {r.take_back && <TakeBack id={r.take_back} leaves onDone={onDone} />}
      </div>
    );
  if ('code' in load.data)
    return (
      <div className="stack">
        <LiveNotice message={message} />
        <Refused code={load.data.code} url={load.data.url} />
        {r.take_back && <TakeBack id={r.take_back} leaves onDone={onDone} />}
      </div>
    );

  const { team } = load.data;
  const part: Part = { id: r.id!, name: r.name, team, onDone };
  const joined = team.status === 'joined';
  const working = team.on && !team.frozen;
  const mayStop = team.on && team.permission === 'admin';
  return (
    <div className="stack">
      <LiveNotice message={message} />
      {team.on && !team.plan.active && team.plan.grace_until && <Notice>The plan of this repository ended. The team notes are read-only until {formatDate(team.plan.grace_until)}.</Notice>}
      {team.on && !team.plan.active && !team.plan.grace_until && <Notice>The plan of this repository ended, so team sync is paused.</Notice>}
      {team.on && team.archived && <Notice>{REFUSED.team_archived}</Notice>}
      {team.frozen === 'new_owner' ? <NewOwner {...part} /> : !team.on && <TurnOn {...part} />}
      {working && team.status === 'removed' && (
        <Section title="An admin removed you">
          <p>You cannot join this team sync until an admin of the repository allows it. Your own notes and your own sync are not affected.</p>
        </Section>
      )}
      {working && !joined && team.status !== 'removed' && <Join {...part} />}
      {team.on && joined && <Standing team={team} synced={r.project !== null} fresh={fresh} />}
      {team.on && <People {...part} />}
      {working && joined && r.project && team.plan.active && !team.archived && <OlderNotes id={r.id!} project={r.project.id} onDone={onDone} />}
      {(team.status === 'left' || team.status === 'removed') && r.project && <TakeBack id={r.id!} onDone={onDone} />}
      {(joined || mayStop) && (
        <Section title="Leave or turn off">
          {joined && <Leave id={r.id!} name={r.name} onDone={onDone} />}
          {mayStop && <TurnOff {...part} />}
        </Section>
      )}
      {team.on && team.enabled && (
        <p className="muted">
          {team.enabled.by ?? 'Someone'} turned on team sync on {formatTime(team.enabled.at)}.
        </p>
      )}
    </div>
  );
}

import { useState, type FormEvent } from 'react';
import { api, ApiError, type JoinPolicy, type ProjectDetail, type ProjectRole, type TeamDetail, type TeamSummary } from '../api';
import { useAction, useLoad, formatTime } from '../hooks';
import { Link, useRouter } from '../router';
import { Badge, CopyBlock, Dialog, EmptyState, LiveNotice, LoadError, Notice, PageHeader, Section } from '../ui';
import { Confirm, Tabs } from '../widgets';
import { InviteButtons, InviteDialog, LinkOnce, useInviteActions } from './Invites';
import { isAdmin, teamError } from './Teams';

type Detail = ProjectDetail['project'];
type Me = ProjectDetail['me'];
type Member = ProjectDetail['members'][number];

const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** What the viewer is called in this project: their project role, else their team role. */
export function roleLabel(project: { owner_type: string }, me: { project_role: ProjectRole | null; team_role: string | null }): string {
  if (project.owner_type === 'account') return 'Owner';
  if (me.project_role) return cap(me.project_role);
  return me.team_role ? `Team ${me.team_role}` : 'Member';
}

function validName(name: string): string {
  const n = name.trim();
  return n.length === 0 ? 'Enter a name.' : n.length > 100 ? 'Use 100 characters or fewer.' : '';
}

/** Origins, how to connect a computer, and the counts. */
function Overview({ detail, members }: { detail: ProjectDetail; members: number }) {
  const { project, me } = detail;
  const team = project.team;
  return (
    <div className="stack">
      <Section title="About this project">
        <dl className="facts compact">
          <dt>Owner</dt>
          <dd>{team ? <Link to={`/teams/${team.id}`}>{team.name}</Link> : 'You (personal project)'}</dd>
          <dt>Your role</dt>
          <dd>{roleLabel(project, me)}</dd>
          <dt>{members === 1 ? 'Member' : 'Members'}</dt>
          <dd>{team ? `${members} in this project` : 'Only you'}</dd>
          {team && (
            <>
              <dt>Joining</dt>
              <dd>{project.join_policy === 'request' ? 'Team members can ask to join' : 'An admin admits people'}</dd>
            </>
          )}
          <dt>Created</dt>
          <dd>
            <time dateTime={new Date(project.created_at).toISOString()}>{formatTime(project.created_at)}</time>
          </dd>
        </dl>
      </Section>
      <Section title="Repositories" description="Mental matches a computer to this project by the repository address.">
        {project.origins.length === 0 ? (
          <p>No repository is linked yet. {project.kind === 'personal' ? 'This project holds notes that belong to no repository.' : 'The first computer that syncs a repository adds it.'}</p>
        ) : (
          <ul className="plain">
            {project.origins.map((o) => (
              <li key={o} className="mono">
                {o}
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Connect a computer">
        {team ? (
          <>
            <p>
              In the repository, run the join command that comes with a team invite. An admin invites you on the Members tab, and the invite page shows
              the command with a one-time join code.
            </p>
            <CopyBlock text="mental join <join code>" label="Copy join command" />
            <p className="muted">Already in this project on another computer? Run this in the repository and Mental finds the project by its address.</p>
            <CopyBlock text="mental sync" label="Copy sync command" />
          </>
        ) : project.kind === 'personal' ? (
          <>
            <p>Notes that belong to no repository live in a folder that is not a git repository. Link that folder once, then run <code>mental sync</code> there.</p>
            <CopyBlock text="mental project link --create" label="Copy link command" />
          </>
        ) : (
          <>
            <p>Run this in the repository on each computer. It finds this project by the repository address.</p>
            <CopyBlock text="mental sync" label="Copy sync command" />
          </>
        )}
      </Section>
    </div>
  );
}

/** Members of a team project: add from the team, invite by email, change roles, remove. */
function MembersTab({
  detail,
  team,
  openMove,
  reload,
}: {
  detail: ProjectDetail;
  team: TeamDetail | null;
  openMove: () => void;
  reload: () => void;
}) {
  const { project, me, members } = detail;
  const [admit, setAdmit] = useState({ account: '', role: 'member' as ProjectRole });
  const [removing, setRemoving] = useState<Member | null>(null);
  const [erasing, setErasing] = useState<Member | null>(null);
  const [inviting, setInviting] = useState(false);
  const [notice, setNotice] = useState('');
  const act = useAction();
  const invites = useInviteActions(reload);

  if (!project.team) {
    return (
      <Section title="Members">
        <p>
          <strong>Only you.</strong> A personal project is yours alone.
        </p>
        {me.can_move ? (
          <>
            <p>
              Moving it to a team keeps the project, its repository and everything synced so far, and lets you add teammates. Your computers keep
              syncing without any change.
            </p>
            <div className="actions">
              <button type="button" className="btn" onClick={openMove}>
                Move to a team
              </button>
            </div>
          </>
        ) : (
          <p>This project holds notes that belong to no repository, so it cannot be shared with a team.</p>
        )}
      </Section>
    );
  }

  const id = project.id;
  const manage = me.can_manage;
  const teamAdmin = isAdmin(me.team_role);
  const active = members.filter((m) => m.status === 'active');
  const requested = members.filter((m) => m.status === 'requested');
  const taken = new Set(members.filter((m) => m.status === 'active' || m.status === 'requested').map((m) => m.account_id));
  const candidates = (team?.members ?? []).filter((m) => m.status === 'active' && !taken.has(m.account_id));
  const pendingInvites = (team?.invites ?? []).filter((i) => (i.status === 'pending' || i.status === 'expired') && i.project_ids.includes(id));
  const done = (text: string) => {
    setNotice(text);
    reload();
  };
  const fail = (fallback: string) => (e: unknown) => teamError(e, fallback);

  async function admitMember(e: FormEvent) {
    e.preventDefault();
    const target = candidates.find((c) => c.account_id === admit.account);
    if (!target) return;
    if (await act.run(() => api.admitProjectMember(id, target.account_id, admit.role), fail('We could not add that person. Try again.'))) {
      setAdmit({ account: '', role: 'member' });
      done(`Added ${target.handle}.`);
    }
  }

  async function changeRole(m: Member, role: ProjectRole) {
    if (await act.run(() => api.admitProjectMember(id, m.account_id, role), fail('We could not change that role. Try again.'))) done(`${m.handle} is now ${role}.`);
  }

  async function approve(m: Member) {
    if (await act.run(() => api.approveProjectMember(id, m.account_id), fail('We could not approve that request. Try again.'))) done(`Approved ${m.handle}.`);
  }

  async function remove(m: Member) {
    if (await act.run(() => api.removeProjectMember(id, m.account_id), fail('We could not remove that member. Try again.'))) {
      setRemoving(null);
      done(`Removed ${m.handle}.`);
    }
  }

  async function erase(m: Member) {
    let erased = 0;
    if (
      await act.run(async () => {
        erased = (await api.eraseProjectRecords(id, m.account_id)).erased;
      }, fail('We could not erase those records. Try again.'))
    ) {
      setErasing(null);
      done(erased === 0 ? `${m.handle} has no records here.` : `Erased ${erased} ${erased === 1 ? 'record' : 'records'} by ${m.handle}.`);
    }
  }

  async function requestJoin() {
    if (await act.run(() => api.requestToJoin(id), fail('We could not send your request. Try again.'))) done('Request sent. A maintainer or admin will review it.');
  }

  const removed = manage && teamAdmin ? (detail.members.filter((m) => m.status === 'removed')) : [];
  return (
    <div className="stack">
      <p className="muted">Team members can see the team. Project members get this project&apos;s notes.</p>
      <LiveNotice message={notice || invites.notice} />
      {(act.error || invites.error) && (
        <p role="alert" className="error">
          {act.error || invites.error}
        </p>
      )}
      {invites.link && (
        <Section title="Invite link">
          <LinkOnce link={invites.link} onDismiss={invites.dismissLink} />
        </Section>
      )}

      {!manage && me.project_status !== 'active' && (
        <Section title="Your access">
          {me.project_status === 'requested' ? (
            <p>Your request to join is waiting for a maintainer or admin.</p>
          ) : project.join_policy === 'request' ? (
            <>
              <p>You are in the team but not in this project yet. You can ask to join.</p>
              <button type="button" className="btn" disabled={act.busy} onClick={() => void requestJoin()}>
                Request to join
              </button>
            </>
          ) : (
            <p>You are in the team but not in this project. An admin adds people to it.</p>
          )}
        </Section>
      )}

      {manage && (
        <div className="actions">
          {teamAdmin && team && (
            <button type="button" className="btn" onClick={() => setInviting(true)}>
              Invite by email
            </button>
          )}
        </div>
      )}
      {manage && team && (
        <InviteDialog
          open={inviting}
          onClose={() => setInviting(false)}
          onInvited={reload}
          team={{ id: team.team.id, name: team.team.name, pro: team.pro }}
          projects={team.projects}
          project={{ id, name: project.name }}
        />
      )}

      {manage && requested.length > 0 && (
        <Section title="Requests to join">
          <ul className="plain">
            {requested.map((m) => (
              <li key={m.account_id} className="item-head">
                <span>{m.handle}</span>
                <button type="button" className="btn" disabled={act.busy} onClick={() => void approve(m)}>
                  Approve <span className="sr-only">{m.handle}</span>
                </button>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {manage && (
        <Section title="Add someone from the team" form={{ onSubmit: admitMember }}>
          {candidates.length === 0 ? (
            <p>Everyone on the team is already in this project. {teamAdmin ? 'Invite someone by email to add a new person.' : ''}</p>
          ) : (
            <>
              <div className="field">
                <label htmlFor="admit-account">Team member</label>
                <select id="admit-account" value={admit.account} onChange={(e) => setAdmit({ ...admit, account: e.target.value })}>
                  <option value="">Choose someone…</option>
                  {candidates.map((c) => (
                    <option key={c.account_id} value={c.account_id}>
                      {c.handle}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="admit-role">Project role</label>
                <select id="admit-role" value={admit.role} onChange={(e) => setAdmit({ ...admit, role: e.target.value as ProjectRole })}>
                  <option value="member">Member</option>
                  <option value="maintainer">Maintainer</option>
                </select>
              </div>
              <button type="submit" className="btn" disabled={act.busy || !admit.account}>
                Add to project
              </button>
            </>
          )}
        </Section>
      )}

      <Section title="Members">
        {active.length === 0 && pendingInvites.length === 0 ? (
          <EmptyState title="No one is in this project yet" />
        ) : (
          <ul className="rows" aria-label="Project members and invites">
            {active.map((m) => (
              <li key={m.account_id}>
                <div className="row-main">
                  <span className="row-title">{m.handle}</span>
                  {manage && m.email && <span className="row-sub">{m.email}</span>}
                </div>
                <div className="row-meta">
                  {manage ? (
                    <>
                      <label htmlFor={`prole-${m.account_id}`} className="sr-only">
                        Project role for {m.handle}
                      </label>
                      <select id={`prole-${m.account_id}`} value={m.role} disabled={act.busy} onChange={(e) => void changeRole(m, e.target.value as ProjectRole)}>
                        <option value="member">Member</option>
                        <option value="maintainer">Maintainer</option>
                      </select>
                    </>
                  ) : (
                    <Badge>{m.role}</Badge>
                  )}
                </div>
                <div className="row-actions">
                  {manage && (
                    <button type="button" className="btn secondary" onClick={() => setRemoving(m)}>
                      Remove <span className="sr-only">{m.handle}</span>
                    </button>
                  )}
                </div>
              </li>
            ))}
            {pendingInvites.map((i) => (
              <li key={i.id}>
                <div className="row-main">
                  <span className="row-title">{i.email}</span>
                  <span className="row-sub">{i.status === 'expired' ? 'Invite expired' : 'Joins the team, then this project'}</span>
                </div>
                <div className="row-meta">
                  <Badge tone={i.status === 'expired' ? 'danger' : 'warn'}>{i.status === 'expired' ? 'Invite expired' : 'Invited'}</Badge>
                </div>
                <div className="row-actions">
                  <InviteButtons invite={i} busy={invites.busy} act={(inv, action) => void invites.act(inv, action)} />
                </div>
              </li>
            ))}
          </ul>
        )}
        {removing && (
          <Confirm
            message={
              <>
                Remove <strong>{removing.handle}</strong> from {project.name}? They stop syncing this project. They stay on the team.
              </>
            }
            confirmLabel={`Remove ${removing.handle}`}
            busy={act.busy}
            onConfirm={() => void remove(removing)}
            onCancel={() => setRemoving(null)}
          />
        )}
      </Section>

      {removed.length > 0 && (
        <Section
          title="Removed members"
          description="Removing someone keeps what they wrote, as part of the team's history. Erase their records to delete them from this project. Teammates' copies are deleted on their next sync."
        >
          <ul className="plain">
            {removed.map((m) => (
              <li key={m.account_id} className="item-head">
                <span>{m.handle}</span>
                <button type="button" className="btn secondary" disabled={act.busy} onClick={() => setErasing(m)}>
                  Erase records <span className="sr-only">by {m.handle}</span>
                </button>
              </li>
            ))}
          </ul>
          {erasing && (
            <Confirm
              message={
                <>
                  Erase every record <strong>{erasing.handle}</strong> wrote to {project.name}? Their team notes, decisions and hops disappear for everyone.
                  This cannot be undone.
                </>
              }
              confirmLabel={`Erase records by ${erasing.handle}`}
              busy={act.busy}
              onConfirm={() => void erase(erasing)}
              onCancel={() => setErasing(null)}
            />
          )}
        </Section>
      )}
    </div>
  );
}

/** Rename, join policy, move to a team, and delete. Each part shows only when the viewer's role allows it. */
function SettingsTab({ detail, openMove, reload }: { detail: ProjectDetail; openMove: () => void; reload: () => void }) {
  const { project, me } = detail;
  const { navigate } = useRouter();
  const [name, setName] = useState(project.name);
  const [invalid, setInvalid] = useState('');
  const [notice, setNotice] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [confirm, setConfirm] = useState('');
  const rename = useAction();
  const policy = useAction();
  const remove = useAction();

  async function save(e: FormEvent) {
    e.preventDefault();
    const problem = validName(name);
    setInvalid(problem);
    setNotice('');
    if (problem || name.trim() === project.name) return;
    if (await rename.run(() => api.renameProject(project.id, name.trim()), (err) => teamError(err, 'We could not rename the project. Try again.'))) {
      setNotice(`Renamed to ${name.trim()}.`);
      reload();
    }
  }

  async function setPolicy(next: JoinPolicy) {
    setNotice('');
    if (await policy.run(() => api.setJoinPolicy(project.id, next), (err) => teamError(err, 'We could not change the join policy. Try again.'))) {
      setNotice(next === 'request' ? 'Team members can now ask to join.' : 'Only admins admit people now.');
      reload();
    }
  }

  async function destroy(e: FormEvent) {
    e.preventDefault();
    if (confirm !== project.name) return;
    if (
      await remove.run(
        () => api.deleteProject(project.id, confirm),
        (err) => teamError(err, 'We could not delete the project. Nothing was deleted. Try again.'),
      )
    )
      navigate('/projects');
  }

  const message = invalid || rename.error;
  return (
    <div className="stack">
      <LiveNotice message={notice} />
      {me.can_manage && (
        <Section title="Name" form={{ onSubmit: save }}>
          <div className="field">
            <label htmlFor="project-name">Project name</label>
            <input
              id="project-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="off"
              aria-invalid={message ? true : undefined}
              aria-describedby={message ? 'project-name-error' : undefined}
            />
          </div>
          {message && (
            <p id="project-name-error" role="alert" className="error">
              {message}
            </p>
          )}
          <button type="submit" className="btn" disabled={rename.busy}>
            {rename.busy ? 'Saving…' : 'Save name'}
          </button>
        </Section>
      )}
      {me.can_manage && project.team && (
        <Section title="Joining" description="How people on the team get into this project.">
          <div className="field">
            <label htmlFor="join-policy">How team members join this project</label>
            <select id="join-policy" value={project.join_policy} disabled={policy.busy} onChange={(e) => void setPolicy(e.target.value as JoinPolicy)}>
              <option value="admin">Admin admits people</option>
              <option value="request">People can request to join</option>
            </select>
          </div>
          {policy.error && (
            <p role="alert" className="error">
              {policy.error}
            </p>
          )}
        </Section>
      )}
      {me.can_move && (
        <Section title="Move to a team" description="Share this project with the people you work with. The project, its repository and its synced notes stay as they are.">
          <button type="button" className="btn secondary" onClick={openMove}>
            Move to a team
          </button>
        </Section>
      )}
      {me.can_delete && (
        <Section
          title="Delete project"
          tone="danger"
          description={
            project.team
              ? 'Deletes the project and everything synced for it, for every member. It cannot be undone.'
              : 'Deletes the project and everything synced for it on every computer. It cannot be undone.'
          }
        >
          <button type="button" className="btn danger" onClick={() => setDeleting(true)}>
            Delete project
          </button>
        </Section>
      )}
      <Dialog
        open={deleting}
        title="Delete project"
        onClose={() => {
          setDeleting(false);
          setConfirm('');
        }}
      >
        <form onSubmit={destroy} noValidate aria-label={`Confirm deleting ${project.name}`}>
          <p>
            This permanently deletes <strong>{project.name}</strong> and everything synced for it{project.team ? ', for every member' : ' on every device'}. It cannot be
            undone. Local Mental notes on your computers are not touched.
          </p>
          <div className="field">
            <label htmlFor="delete-confirm">
              Type <code>{project.name}</code> to confirm
            </label>
            <input id="delete-confirm" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" spellCheck={false} />
          </div>
          {remove.error && (
            <p role="alert" className="error">
              {remove.error}
            </p>
          )}
          <div className="btn-group">
            <button type="submit" className="btn danger" disabled={remove.busy || confirm !== project.name}>
              {remove.busy ? 'Deleting…' : 'Delete project'}
            </button>
            <button type="button" className="btn secondary" onClick={() => setDeleting(false)}>
              Keep it
            </button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}

interface Choice {
  team: TeamSummary;
  pro: boolean | null;
}

/** Move a personal project to a team the viewer owns or administers. */
function MoveDialog({ project, onClose, onMoved }: { project: Detail; onClose: () => void; onMoved: (team: string) => void }) {
  const [load] = useLoad(async (): Promise<Choice[]> => {
    const { teams } = await api.teams();
    const mine = teams.filter((t) => isAdmin(t.role));
    return Promise.all(mine.map(async (t) => ({ team: t, pro: (await api.team(t.id)).pro })));
  }, 'We could not load your teams.');
  const [teamId, setTeamId] = useState('');
  const [clash, setClash] = useState<{ id: string; name: string } | null>(null);
  const act = useAction();

  async function submit(e: FormEvent) {
    e.preventDefault();
    const choice = load.status === 'ready' ? load.data.find((c) => c.team.id === teamId) : undefined;
    if (!choice) return;
    setClash(null);
    const ok = await act.run(
      () => api.moveProject(project.id, choice.team.id),
      (err) => {
        if (err instanceof ApiError && err.code === 'origin_conflict') {
          const other = err.extra.project as { id?: string; name?: string } | undefined;
          if (other?.id && other.name) setClash({ id: other.id, name: other.name });
          return err.message;
        }
        if (err instanceof ApiError && err.code === 'pro_required') return `${choice.team.name} has no Pro, so it cannot hold projects. Ask the maintainer for a preview grant.`;
        if (err instanceof ApiError && err.code === 'project_limit') return `${choice.team.name} already holds as many projects as a team can.`;
        return teamError(err, 'We could not move the project. Nothing changed. Try again.');
      },
    );
    if (ok) onMoved(choice.team.name);
  }

  return (
    <Dialog open title={`Move ${project.name} to a team`} onClose={onClose}>
      {load.status === 'loading' && <p role="status">Loading your teams…</p>}
      {load.status === 'error' && <p role="alert" className="error">{load.message}</p>}
      {load.status === 'ready' &&
        (load.data.length === 0 ? (
          <div className="stack">
            <p>You can only move a project to a team you own or administer. You do not have one yet.</p>
            <div className="btn-group">
              <Link to="/teams" className="btn">
                Go to Teams
              </Link>
              <button type="button" className="btn secondary" onClick={onClose}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={submit} noValidate aria-label="Move to a team">
            <ul className="plain bullets">
              <li>The project keeps its name, repository and everything synced so far.</li>
              <li>Your computers keep syncing. You do not need to do anything on them.</li>
              <li>You become the first member. Other team members are not added until you add them.</li>
              <li>What was synced before the move stays private to you. Teammates see notes written from now on.</li>
            </ul>
            <div className="field">
              <label htmlFor="move-team">Team</label>
              <select id="move-team" value={teamId} onChange={(e) => setTeamId(e.target.value)}>
                <option value="">Choose a team…</option>
                {load.data.map((c) => (
                  <option key={c.team.id} value={c.team.id} disabled={c.pro === false}>
                    {c.team.name}
                    {c.pro === false ? ' (no team Pro)' : ''}
                  </option>
                ))}
              </select>
            </div>
            {act.error && (
              <p role="alert" className="error">
                {act.error}{' '}
                {clash && (
                  <Link to={`/projects/${clash.id}`} onClick={onClose}>
                    Open {clash.name}
                  </Link>
                )}
              </p>
            )}
            <div className="btn-group">
              <button type="submit" className="btn" disabled={act.busy || !teamId}>
                {act.busy ? 'Moving…' : 'Move project'}
              </button>
              <button type="button" className="btn secondary" onClick={onClose}>
                Cancel
              </button>
            </div>
          </form>
        ))}
    </Dialog>
  );
}

/** One project: Overview, Members and Settings. `tab` picks the tab that opens first. */
export function ProjectPage({ id, tab }: { id: string; tab?: 'overview' | 'members' | 'settings' }) {
  const [load, reload] = useLoad(async () => {
    const detail = await api.project(id);
    const team = detail.project.team && detail.me.can_manage ? await api.team(detail.project.team.id) : null;
    return { detail, team };
  }, 'We could not load this project.');
  const [moving, setMoving] = useState(false);
  const [moved, setMoved] = useState('');
  const crumb = <Link to="/projects">All projects</Link>;

  if (load.status !== 'ready') {
    return (
      <div className="page">
        <PageHeader title="Project" crumb={crumb} />
        {load.status === 'loading' ? <p role="status">Loading project…</p> : <LoadError message={load.message} onRetry={reload} />}
      </div>
    );
  }

  const { detail, team } = load.data;
  const { project, me } = detail;
  const memberCount = project.team ? detail.members.filter((m) => m.status === 'active').length : 1;
  const tabs = [
    { id: 'overview', label: 'Overview', content: <Overview detail={detail} members={memberCount} /> },
    { id: 'members', label: 'Members', content: <MembersTab detail={detail} team={team} openMove={() => setMoving(true)} reload={reload} /> },
    ...(me.can_manage || me.can_delete || me.can_move
      ? [{ id: 'settings', label: 'Settings', content: <SettingsTab detail={detail} openMove={() => setMoving(true)} reload={reload} /> }]
      : []),
  ];
  return (
    <div className="page">
      <PageHeader
        title={project.name}
        crumb={crumb}
        meta={
          <>
            {project.team ? <Badge>Team: {project.team.name}</Badge> : <Badge>Personal</Badge>}
            <Badge tone="ok">{roleLabel(project, me)}</Badge>
          </>
        }
        actions={
          me.can_move && (
            <button type="button" className="btn" onClick={() => setMoving(true)}>
              Move to a team
            </button>
          )
        }
      />
      {moved && <Notice tone="success">{`${project.name} now belongs to ${moved}. Your computers keep syncing.`}</Notice>}
      <Tabs label="Project sections" tabs={tabs} initial={tab} key={project.owner_type} />
      {moving && (
        <MoveDialog
          project={project}
          onClose={() => setMoving(false)}
          onMoved={(name) => {
            setMoving(false);
            setMoved(name);
            reload();
          }}
        />
      )}
    </div>
  );
}

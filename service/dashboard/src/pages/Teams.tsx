import { useState, type FormEvent } from 'react';
import { api, ApiError, type TeamDetail, type TeamMember, type TeamRole } from '../api';
import { describeError, formatTime, useAction, useLoad, usePageHeading } from '../hooks';
import { Link, useRouter } from '../router';
import { useSession } from '../session';
import { Confirm, Tabs } from '../widgets';
import { TeamInvites } from './TeamInvites';
import { TeamProjects } from './TeamProjects';

const MAX_TEAM_NAME = 100;

export const isAdmin = (role: TeamRole | null) => role === 'owner' || role === 'admin';

export const PRO_REQUIRED = 'Mental Pro is required to do this. Ask the maintainer for a preview grant.';

/** Plain-language text for the codes the team calls return. */
export function teamError(e: unknown, fallback: string): string {
  if (e instanceof ApiError) {
    if (e.status === 403 && e.code === 'forbidden') return 'You do not have permission to do that.';
    if (e.code === 'pro_required') return PRO_REQUIRED;
    if (e.code === 'pro_lapsed') return 'Pro has ended, so this is read-only until it is renewed. Ask the maintainer for a preview grant.';
  }
  return describeError(e, fallback);
}

function CreateTeam({ onCreated, pro }: { onCreated: (name: string) => void; pro: boolean }) {
  const [name, setName] = useState('');
  const [invalid, setInvalid] = useState('');
  const { busy, error, run } = useAction();

  async function submit(e: FormEvent) {
    e.preventDefault();
    const n = name.trim();
    const problem = n.length === 0 ? 'Enter a name.' : n.length > MAX_TEAM_NAME ? `Use ${MAX_TEAM_NAME} characters or fewer.` : '';
    setInvalid(problem);
    if (problem) return;
    if (await run(() => api.createTeam(n), (err) => teamError(err, 'We could not create the team. Try again.'))) {
      setName('');
      onCreated(n);
    }
  }
  const message = invalid || error;
  return (
    <form className="item" onSubmit={submit} noValidate aria-labelledby="create-team-heading">
      <h2 id="create-team-heading">New team</h2>
      <div className="field">
        <label htmlFor="new-team-name">Team name</label>
        <input
          id="new-team-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoComplete="off"
          aria-invalid={message ? true : undefined}
          aria-describedby={message ? 'new-team-error' : undefined}
        />
      </div>
      {message && (
        <p id="new-team-error" role="alert" className="error">
          {message}
        </p>
      )}
      {!pro && (
        <p id="create-team-pro" role="note" className="warning">
          Creating a team needs Mental Pro, and Pro is not active on this account. Ask the maintainer for a preview
          grant.
        </p>
      )}
      <button type="submit" className="btn" disabled={busy || !pro} aria-describedby={pro ? undefined : 'create-team-pro'}>
        {busy ? 'Creating…' : 'Create team'}
      </button>
    </form>
  );
}

/** The teams you belong to, and a form to create one. */
export function TeamsPage() {
  const heading = usePageHeading('Teams');
  const [load, reload] = useLoad(() => api.teams(), 'We could not load your teams.');
  const [created, setCreated] = useState('');
  const { state } = useSession();
  // Grace is read-only: creating a team needs Pro that is active now.
  const pro = state.status !== 'in' || state.me.pro.state === 'active';
  return (
    <section>
      <h1 ref={heading} tabIndex={-1}>
        Teams
      </h1>
      <CreateTeam
        pro={pro}
        onCreated={(n) => {
          setCreated(n);
          reload();
        }}
      />
      <p role="status" className={created ? 'notice' : 'sr-only'}>
        {created ? `Created ${created}.` : ''}
      </p>
      {load.status === 'loading' && <p role="status">Loading teams…</p>}
      {load.status === 'error' && (
        <div role="alert">
          <p className="error">{load.message}</p>
          <button type="button" className="btn secondary" onClick={reload}>
            Try again
          </button>
        </div>
      )}
      {load.status === 'ready' &&
        (load.data.teams.length === 0 ? (
          <p>You are not in a team yet. Create one above, or open an invite link someone sent you.</p>
        ) : (
          <ul className="list">
            {load.data.teams.map((t) => (
              <li key={t.id} className="item">
                <div className="item-head">
                  <h2>
                    <Link to={`/teams/${t.id}`}>{t.name}</Link>
                  </h2>
                  <span className="badge">{t.role}</span>
                  {t.pro !== undefined && <span className={t.pro ? 'badge' : 'badge off'}>{t.pro ? 'Team Pro' : 'No team Pro'}</span>}
                </div>
              </li>
            ))}
          </ul>
        ))}
    </section>
  );
}

function Members({ detail, reload }: { detail: TeamDetail; reload: () => void }) {
  const { state } = useSession();
  const { navigate } = useRouter();
  const me = state.status === 'in' ? state.me.account.id : '';
  const viewer = detail.role;
  const [confirming, setConfirming] = useState<TeamMember | 'leave' | null>(null);
  const [notice, setNotice] = useState('');
  const { busy, error, setError, run } = useAction();
  const members = detail.members.filter((m) => m.status !== 'removed');
  const id = detail.team.id;

  function changeRole(m: TeamMember, role: TeamRole) {
    setNotice('');
    void run(
      () => api.setMemberRole(id, m.account_id, role),
      (e) =>
        e instanceof ApiError && e.status === 409
          ? 'A team must keep at least one owner. Make someone else an owner first.'
          : teamError(e, 'We could not change that role. Try again.'),
    ).then((ok) => {
      if (ok) {
        setNotice(`${m.handle} is now ${role}.`);
        reload();
      }
    });
  }

  async function remove(m: TeamMember) {
    if (await run(() => api.removeMember(id, m.account_id), (e) => teamError(e, 'We could not remove that member. Try again.'))) {
      setConfirming(null);
      setNotice(`Removed ${m.handle}.`);
      reload();
    }
  }

  async function leave() {
    const ok = await run(
      () => api.leaveTeam(id),
      (e) =>
        e instanceof ApiError && e.status === 409
          ? 'You are the only owner, so you cannot leave. Make another member an owner first, then leave.'
          : teamError(e, 'We could not remove you from the team. Try again.'),
    );
    if (ok) navigate('/teams');
    else setConfirming(null);
  }

  /** An owner edits anyone. An admin edits members and admins, never an owner. */
  const canEdit = (m: TeamMember) => viewer === 'owner' || (viewer === 'admin' && m.role !== 'owner');

  return (
    <div>
      <p role="status" className={notice ? 'notice' : 'sr-only'}>
        {notice}
      </p>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div className="tablewrap" role="region" aria-label="Team members" tabIndex={0}>
        <table>
          <caption className="sr-only">Team members</caption>
          <thead>
            <tr>
              <th scope="col">Handle</th>
              {isAdmin(viewer) && <th scope="col">Email</th>}
              <th scope="col">Role</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {members.map((m) => {
              const self = m.account_id === me;
              return (
                <tr key={m.account_id}>
                  <th scope="row">
                    {m.handle}
                    {self && <> <span className="badge">You</span></>}
                  </th>
                  {isAdmin(viewer) && <td>{m.email ?? ''}</td>}
                  <td>
                    {canEdit(m) && !self ? (
                      <>
                        <label htmlFor={`role-${m.account_id}`} className="sr-only">
                          Role for {m.handle}
                        </label>
                        <select
                          id={`role-${m.account_id}`}
                          value={m.role}
                          disabled={busy}
                          onChange={(e) => changeRole(m, e.target.value as TeamRole)}
                        >
                          <option value="member">member</option>
                          <option value="admin">admin</option>
                          {viewer === 'owner' && <option value="owner">owner</option>}
                        </select>
                      </>
                    ) : (
                      <span className="badge">{m.role}</span>
                    )}
                  </td>
                  <td>
                    {canEdit(m) && !self && (
                      <button
                        type="button"
                        className="btn secondary"
                        onClick={() => {
                          setError('');
                          setConfirming(m);
                        }}
                      >
                        Remove <span className="sr-only">{m.handle}</span>
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {confirming && confirming !== 'leave' && (
        <Confirm
          message={
            <>
              Remove <strong>{confirming.handle}</strong> from {detail.team.name}? They lose access to every team
              project right away.
            </>
          }
          confirmLabel={`Remove ${confirming.handle}`}
          busy={busy}
          onConfirm={() => void remove(confirming)}
          onCancel={() => setConfirming(null)}
        />
      )}
      <div className="item danger-zone">
        <h2>Leave this team</h2>
        <p>You lose access to every team project. An admin can invite you again.</p>
        {confirming === 'leave' ? (
          <Confirm
            message={`Leave ${detail.team.name}?`}
            confirmLabel="Leave team"
            busy={busy}
            onConfirm={() => void leave()}
            onCancel={() => setConfirming(null)}
          />
        ) : (
          <button
            type="button"
            className="btn secondary"
            onClick={() => {
              setError('');
              setConfirming('leave');
            }}
          >
            Leave team
          </button>
        )}
      </div>
    </div>
  );
}

function AuditLog({ team }: { team: string }) {
  const [load, reload] = useLoad(() => api.audit(team), 'We could not load the audit log.');
  if (load.status === 'loading') return <p role="status">Loading audit log…</p>;
  if (load.status === 'error')
    return (
      <div role="alert">
        <p className="error">{load.message}</p>
        <button type="button" className="btn secondary" onClick={reload}>
          Try again
        </button>
      </div>
    );
  if (load.data.length === 0) return <p>Nothing recorded yet.</p>;
  return (
    <div className="tablewrap" role="region" aria-label="Audit log" tabIndex={0}>
      <table>
        <caption className="sr-only">Audit log, newest first</caption>
        <thead>
          <tr>
            <th scope="col">When</th>
            <th scope="col">Who</th>
            <th scope="col">Action</th>
            <th scope="col">Target</th>
          </tr>
        </thead>
        <tbody>
          {load.data.map((e) => (
            <tr key={e.id}>
              <td>
                <time dateTime={new Date(e.created_at).toISOString()}>{formatTime(e.created_at)}</time>
              </td>
              <td>{e.actor ?? '—'}</td>
              <td className="mono">{e.action}</td>
              <td>{e.target ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** One team: members, projects, and (for admins) invites and the audit log. */
export function TeamPage({ id }: { id: string }) {
  const [load, reload] = useLoad(() => api.team(id), 'We could not load this team.');
  const title = load.status === 'ready' ? load.data.team.name : 'Team';
  const heading = usePageHeading(title);

  if (load.status !== 'ready') {
    return (
      <section>
        <h1 ref={heading} tabIndex={-1}>
          Team
        </h1>
        {load.status === 'loading' ? (
          <p role="status">Loading team…</p>
        ) : (
          <div role="alert">
            <p className="error">{load.message}</p>
            <button type="button" className="btn secondary" onClick={reload}>
              Try again
            </button>
          </div>
        )}
        <Link to="/teams" className="btn secondary">
          All teams
        </Link>
      </section>
    );
  }

  const detail = load.data;
  const admin = isAdmin(detail.role);
  const tabs = [
    { id: 'members', label: 'Members', content: <Members detail={detail} reload={reload} /> },
    { id: 'projects', label: 'Projects', content: <TeamProjects detail={detail} admin={admin} reload={reload} /> },
    ...(admin
      ? [
          { id: 'invites', label: 'Invites', content: <TeamInvites detail={detail} reload={reload} /> },
          { id: 'audit', label: 'Audit log', content: <AuditLog team={detail.team.id} /> },
        ]
      : []),
  ];
  return (
    <section>
      <div className="item-head">
        <h1 ref={heading} tabIndex={-1}>
          {detail.team.name}
        </h1>
        {detail.role && <span className="badge">{detail.role}</span>}
        {detail.pro !== null && <span className={detail.pro ? 'badge' : 'badge off'}>{detail.pro ? 'Team Pro' : 'No team Pro'}</span>}
      </div>
      {detail.pro === false && (
        <p role="note" className="warning">
          This team does not have Pro, so its projects cannot sync and new invites are off. Pro comes from the team
          itself or from one of its owners. Ask the maintainer for a preview grant.
        </p>
      )}
      <p>
        <Link to="/teams">All teams</Link>
      </p>
      <Tabs label="Team sections" tabs={tabs} />
    </section>
  );
}

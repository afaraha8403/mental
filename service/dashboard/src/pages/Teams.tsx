import { useState, type FormEvent } from 'react';
import { api, ApiError, type TeamDetail, type TeamMember, type TeamRole } from '../api';
import { describeError, formatTime, useAction, useLoad } from '../hooks';
import { Link, useRouter } from '../router';
import { useSession } from '../session';
import { Badge, Dialog, EmptyState, LiveNotice, LoadError, PageHeader, Section } from '../ui';
import { Confirm, Tabs } from '../widgets';
import { InviteButtons, InviteDialog, LinkOnce, useInviteActions } from './Invites';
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

function CreateTeam({ onCreated, onCancel, pro }: { onCreated: (name: string) => void; onCancel: () => void; pro: boolean }) {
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
    <form onSubmit={submit} noValidate aria-label="New team">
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
      <div className="btn-group">
        <button type="submit" className="btn" disabled={busy || !pro} aria-describedby={pro ? undefined : 'create-team-pro'}>
          {busy ? 'Creating…' : 'Create team'}
        </button>
        <button type="button" className="btn secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** The teams you belong to, and a dialog to create one. */
export function TeamsPage() {
  const [load, reload] = useLoad(() => api.teams(), 'We could not load your teams.');
  const [created, setCreated] = useState('');
  const [creating, setCreating] = useState(false);
  const { state } = useSession();
  // Grace is read-only: creating a team needs Pro that is active now.
  const pro = state.status !== 'in' || state.me.pro.state === 'active';
  const newTeam = (
    <button type="button" className="btn" onClick={() => setCreating(true)}>
      New team
    </button>
  );
  return (
    <div className="page">
      <PageHeader title="Teams" description="Share projects with the people you work with." actions={newTeam} />
      <Dialog open={creating} title="New team" onClose={() => setCreating(false)}>
        <CreateTeam
          pro={pro}
          onCancel={() => setCreating(false)}
          onCreated={(n) => {
            setCreating(false);
            setCreated(n);
            reload();
          }}
        />
      </Dialog>
      <LiveNotice message={created ? `Created ${created}.` : ''} />
      {load.status === 'loading' && <p role="status">Loading teams…</p>}
      {load.status === 'error' && <LoadError message={load.message} onRetry={reload} />}
      {load.status === 'ready' &&
        (load.data.teams.length === 0 ? (
          <EmptyState title="You are not in a team yet">
            Create one with New team, or open an invite link someone sent you.
          </EmptyState>
        ) : (
          <ul className="cards">
            {load.data.teams.map((t) => (
              <li key={t.id} className="item">
                <div className="item-head">
                  <h2>
                    <Link to={`/teams/${t.id}`}>{t.name}</Link>
                  </h2>
                </div>
                <div className="meta">
                  <Badge>{t.role}</Badge>
                  {t.pro !== undefined && <Badge tone={t.pro ? 'ok' : 'danger'}>{t.pro ? 'Team Pro' : 'No team Pro'}</Badge>}
                </div>
              </li>
            ))}
          </ul>
        ))}
    </div>
  );
}

function Members({ detail, reload }: { detail: TeamDetail; reload: () => void }) {
  const { state } = useSession();
  const me = state.status === 'in' ? state.me.account.id : '';
  const viewer = detail.role;
  const [confirming, setConfirming] = useState<TeamMember | null>(null);
  const [inviting, setInviting] = useState(false);
  const [notice, setNotice] = useState('');
  const { busy, error, setError, run } = useAction();
  const invites = useInviteActions(reload);
  const members = detail.members.filter((m) => m.status !== 'removed');
  // A pending or expired invite is a person who has not joined yet. Accepted and revoked ones are history.
  const invited = (detail.invites ?? []).filter((i) => i.status === 'pending' || i.status === 'expired');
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

  /** An owner edits anyone. An admin edits members and admins, never an owner. */
  const canEdit = (m: TeamMember) => viewer === 'owner' || (viewer === 'admin' && m.role !== 'owner');

  return (
    <div className="stack">
      <LiveNotice message={notice || invites.notice} />
      {(error || invites.error) && (
        <p role="alert" className="error">
          {error || invites.error}
        </p>
      )}
      {isAdmin(viewer) && (
        <div className="actions">
          <button type="button" className="btn" onClick={() => setInviting(true)}>
            Invite
          </button>
        </div>
      )}
      <InviteDialog
        open={inviting}
        onClose={() => setInviting(false)}
        onInvited={reload}
        team={{ id, name: detail.team.name, pro: detail.pro }}
        projects={detail.projects}
      />
      {invites.link && (
        <Section title="Invite link">
          <LinkOnce link={invites.link} onDismiss={invites.dismissLink} />
        </Section>
      )}
      <ul className="rows" aria-label="Team members and invites">
        {members.map((m) => {
          const self = m.account_id === me;
          return (
            <li key={m.account_id}>
              <div className="row-main">
                <span className="row-title">
                  {m.handle}
                  {self && (
                    <>
                      {' '}
                      <Badge>You</Badge>
                    </>
                  )}
                </span>
                {isAdmin(viewer) && m.email && <span className="row-sub">{m.email}</span>}
              </div>
              <div className="row-meta">
                {canEdit(m) && !self ? (
                  <>
                    <label htmlFor={`role-${m.account_id}`} className="sr-only">
                      Role for {m.handle}
                    </label>
                    <select id={`role-${m.account_id}`} value={m.role} disabled={busy} onChange={(e) => changeRole(m, e.target.value as TeamRole)}>
                      <option value="member">Member</option>
                      <option value="admin">Admin</option>
                      {viewer === 'owner' && <option value="owner">Owner</option>}
                    </select>
                  </>
                ) : (
                  <Badge>{m.role}</Badge>
                )}
              </div>
              <div className="row-actions">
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
              </div>
            </li>
          );
        })}
        {invited.map((i) => (
          <li key={i.id}>
            <div className="row-main">
              <span className="row-title">{i.email}</span>
              <span className="row-sub">
                {i.status === 'expired' ? 'Invite expired' : i.expires_at ? `Invite expires ${formatTime(i.expires_at)}` : 'Waiting to accept'}
                {i.projects.length > 0 && ` · ${i.projects.join(', ')}`}
              </span>
            </div>
            <div className="row-meta">
              <Badge tone={i.status === 'expired' ? 'danger' : 'warn'}>{i.status === 'expired' ? 'Invite expired' : 'Invited'}</Badge>
              <Badge>{i.role}</Badge>
            </div>
            <div className="row-actions">
              <InviteButtons invite={i} busy={invites.busy} act={(inv, action) => void invites.act(inv, action)} />
            </div>
          </li>
        ))}
      </ul>
      {confirming && (
        <Confirm
          message={
            <>
              Remove <strong>{confirming.handle}</strong> from {detail.team.name}? They lose access to every team project right away.
            </>
          }
          confirmLabel={`Remove ${confirming.handle}`}
          busy={busy}
          onConfirm={() => void remove(confirming)}
          onCancel={() => setConfirming(null)}
        />
      )}
    </div>
  );
}

/** Leave the team, and for owners and admins the audit log. */
function TeamSettings({ detail }: { detail: TeamDetail }) {
  const { navigate } = useRouter();
  const [leaving, setLeaving] = useState(false);
  const { busy, error, setError, run } = useAction();
  const id = detail.team.id;

  async function leave() {
    const ok = await run(
      () => api.leaveTeam(id),
      (e) =>
        e instanceof ApiError && e.status === 409
          ? 'You are the only owner, so you cannot leave. Make another member an owner first, then leave.'
          : teamError(e, 'We could not remove you from the team. Try again.'),
    );
    if (ok) navigate('/teams');
    else setLeaving(false);
  }

  return (
    <div className="stack">
      {isAdmin(detail.role) && (
        <Section title="Audit log" description="The newest changes to this team: members, invites and projects.">
          <AuditLog team={id} />
        </Section>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <Section title="Leave this team" tone="danger" description="You lose access to every team project. An admin can invite you again.">
        {leaving ? (
          <Confirm message={`Leave ${detail.team.name}?`} confirmLabel="Leave team" busy={busy} onConfirm={() => void leave()} onCancel={() => setLeaving(false)} />
        ) : (
          <button
            type="button"
            className="btn secondary"
            onClick={() => {
              setError('');
              setLeaving(true);
            }}
          >
            Leave team
          </button>
        )}
      </Section>
    </div>
  );
}

function AuditLog({ team }: { team: string }) {
  const [load, reload] = useLoad(() => api.audit(team), 'We could not load the audit log.');
  if (load.status === 'loading') return <p role="status">Loading audit log…</p>;
  if (load.status === 'error') return <LoadError message={load.message} onRetry={reload} />;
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

/** One team: members with pending invites, projects, and settings (the audit log for admins, and leaving). */
export function TeamPage({ id }: { id: string }) {
  const [load, reload] = useLoad(() => api.team(id), 'We could not load this team.');
  const back = <Link to="/teams">All teams</Link>;

  if (load.status !== 'ready') {
    return (
      <div className="page">
        <PageHeader title="Team" crumb={back} />
        {load.status === 'loading' ? <p role="status">Loading team…</p> : <LoadError message={load.message} onRetry={reload} />}
      </div>
    );
  }

  const detail = load.data;
  const admin = isAdmin(detail.role);
  const tabs = [
    { id: 'members', label: 'Members', content: <Members detail={detail} reload={reload} /> },
    { id: 'projects', label: 'Projects', content: <TeamProjects detail={detail} admin={admin} reload={reload} /> },
    { id: 'settings', label: 'Settings', content: <TeamSettings detail={detail} /> },
  ];
  return (
    <div className="page">
      <PageHeader
        title={detail.team.name}
        crumb={back}
        description="Team members can see the team. Project members get that project's notes, so add people to each project from its Members tab."
        meta={
          <>
            {detail.role && <Badge>{detail.role}</Badge>}
            {detail.pro !== null && <Badge tone={detail.pro ? 'ok' : 'danger'}>{detail.pro ? 'Team Pro' : 'No team Pro'}</Badge>}
          </>
        }
      />
      {detail.pro === false && (
        <p role="note" className="warning">
          This team does not have Pro, so its projects cannot sync and new invites are off. Pro comes from the team
          itself or from one of its owners. Ask the maintainer for a preview grant.
        </p>
      )}
      <Tabs label="Team sections" tabs={tabs} />
    </div>
  );
}

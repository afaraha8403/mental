import { useState, type FormEvent } from 'react';
import { api, type JoinPolicy, type ProjectMember, type ProjectRole } from '../api';
import { useAction, useLoad, usePageHeading } from '../hooks';
import { Link } from '../router';
import { useSession } from '../session';
import { Confirm } from '../widgets';
import { isAdmin, teamError } from './Teams';

/** Admit, remove and approve people on one team project, and set how people join. */
export function ProjectMembersPage({ id }: { id: string }) {
  const { state } = useSession();
  const me = state.status === 'in' ? state.me.account.id : '';
  const [load, reload] = useLoad(async () => {
    const pm = await api.projectMembers(id);
    const team = await api.team(pm.project.team_id);
    return { pm, team };
  }, 'We could not load this project.');
  const title = load.status === 'ready' ? `${load.data.pm.project.name}: members` : 'Project members';
  const heading = usePageHeading(title);
  const [admit, setAdmit] = useState({ account: '', role: 'member' as ProjectRole });
  const [removing, setRemoving] = useState<ProjectMember | null>(null);
  const [erasing, setErasing] = useState<ProjectMember | null>(null);
  const [notice, setNotice] = useState('');
  const act = useAction();

  if (load.status !== 'ready') {
    return (
      <section>
        <h1 ref={heading} tabIndex={-1}>
          Project members
        </h1>
        {load.status === 'loading' ? (
          <p role="status">Loading project…</p>
        ) : (
          <div role="alert">
            <p className="error">{load.message}</p>
            <button type="button" className="btn secondary" onClick={reload}>
              Try again
            </button>
          </div>
        )}
      </section>
    );
  }

  const { pm, team } = load.data;
  const { project } = pm;
  const mine = pm.members.find((m) => m.account_id === me);
  const manage = isAdmin(team.role) || (mine?.status === 'active' && mine.role === 'maintainer');
  const active = pm.members.filter((m) => m.status === 'active');
  const requested = pm.members.filter((m) => m.status === 'requested');
  const removed = pm.members.filter((m) => m.status === 'removed');
  // Erasing another person's records is for team owners and admins, not project maintainers.
  const mayErase = isAdmin(team.role);
  const taken = new Set(pm.members.filter((m) => m.status === 'active' || m.status === 'requested').map((m) => m.account_id));
  const candidates = team.members.filter((m) => m.status === 'active' && !taken.has(m.account_id));

  const done = (text: string) => {
    setNotice(text);
    reload();
  };
  const fail = (fallback: string) => (e: unknown) => teamError(e, fallback);

  async function admitMember(e: FormEvent) {
    e.preventDefault();
    const target = candidates.find((c) => c.account_id === admit.account);
    if (!target) return;
    if (await act.run(() => api.admitProjectMember(id, target.account_id, admit.role), fail('We could not admit that person. Try again.'))) {
      setAdmit({ account: '', role: 'member' });
      done(`Admitted ${target.handle}.`);
    }
  }

  async function setPolicy(policy: JoinPolicy) {
    if (await act.run(() => api.setJoinPolicy(id, policy), fail('We could not change the join policy. Try again.')))
      done(policy === 'request' ? 'People can now ask to join.' : 'Only admins can admit people now.');
  }

  async function approve(m: ProjectMember) {
    if (await act.run(() => api.approveProjectMember(id, m.account_id), fail('We could not approve that request. Try again.')))
      done(`Approved ${m.handle}.`);
  }

  async function remove(m: ProjectMember) {
    if (await act.run(() => api.removeProjectMember(id, m.account_id), fail('We could not remove that member. Try again.'))) {
      setRemoving(null);
      done(`Removed ${m.handle}.`);
    }
  }

  async function erase(m: ProjectMember) {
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
    if (await act.run(() => api.requestToJoin(id), (e) => teamError(e, 'We could not send your request. Try again.')))
      done('Request sent. A maintainer or admin will review it.');
  }

  return (
    <section>
      <h1 ref={heading} tabIndex={-1}>
        {project.name}: members
      </h1>
      <p>
        <Link to={`/teams/${team.team.id}`}>Back to {team.team.name}</Link>
      </p>
      <p role="status" className={notice ? 'notice' : 'sr-only'}>
        {notice}
      </p>
      {act.error && (
        <p role="alert" className="error">
          {act.error}
        </p>
      )}

      {!manage && (
        <div className="item">
          <h2>Your access</h2>
          {mine?.status === 'active' ? (
            <p>You are a member of this project.</p>
          ) : mine?.status === 'requested' ? (
            <p>Your request to join is waiting for a maintainer or admin.</p>
          ) : project.join_policy === 'request' ? (
            <>
              <p>You are not in this project yet. You can ask to join.</p>
              <button type="button" className="btn" disabled={act.busy} onClick={() => void requestJoin()}>
                Request to join
              </button>
            </>
          ) : (
            <p>You are not in this project. An admin admits people to it.</p>
          )}
        </div>
      )}

      {manage && (
        <>
          <div className="item">
            <h2>Join policy</h2>
            <div className="field">
              <label htmlFor="join-policy">How team members join this project</label>
              <select
                id="join-policy"
                value={project.join_policy}
                disabled={act.busy}
                onChange={(e) => void setPolicy(e.target.value as JoinPolicy)}
              >
                <option value="admin">Admin admits people</option>
                <option value="request">People can request to join</option>
              </select>
            </div>
          </div>

          {requested.length > 0 && (
            <div className="item">
              <h2>Requests to join</h2>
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
            </div>
          )}

          <form className="item" onSubmit={admitMember} noValidate aria-labelledby="admit-heading">
            <h2 id="admit-heading">Admit a team member</h2>
            {candidates.length === 0 ? (
              <p>Everyone on the team is already in this project.</p>
            ) : (
              <>
                <div className="field">
                  <label htmlFor="admit-account">Team member</label>
                  <select
                    id="admit-account"
                    value={admit.account}
                    onChange={(e) => setAdmit({ ...admit, account: e.target.value })}
                  >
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
                  <select
                    id="admit-role"
                    value={admit.role}
                    onChange={(e) => setAdmit({ ...admit, role: e.target.value as ProjectRole })}
                  >
                    <option value="member">member</option>
                    <option value="maintainer">maintainer</option>
                  </select>
                </div>
                <button type="submit" className="btn" disabled={act.busy || !admit.account}>
                  Admit
                </button>
              </>
            )}
          </form>
        </>
      )}

      <div className="item">
        <h2>Members</h2>
        {active.length === 0 ? (
          <p>No one is in this project yet.</p>
        ) : (
          <div className="tablewrap" role="region" aria-label="Project members" tabIndex={0}>
            <table>
              <caption className="sr-only">Project members</caption>
              <thead>
                <tr>
                  <th scope="col">Handle</th>
                  <th scope="col">Role</th>
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {active.map((m) => (
                  <tr key={m.account_id}>
                    <th scope="row">{m.handle}</th>
                    <td>
                      <span className="badge">{m.role}</span>
                    </td>
                    <td>
                      {manage && (
                        <button type="button" className="btn secondary" onClick={() => setRemoving(m)}>
                          Remove <span className="sr-only">{m.handle}</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {removing && (
          <Confirm
            message={
              <>
                Remove <strong>{removing.handle}</strong> from {project.name}? They stop syncing this project.
              </>
            }
            confirmLabel={`Remove ${removing.handle}`}
            busy={act.busy}
            onConfirm={() => void remove(removing)}
            onCancel={() => setRemoving(null)}
          />
        )}
      </div>

      {manage && mayErase && removed.length > 0 && (
        <div className="item">
          <h2>Removed members</h2>
          <p>
            Removing someone keeps what they wrote, as part of the team&apos;s history. Erase their records to delete
            them from this project. Teammates&apos; copies are deleted on their next sync.
          </p>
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
                  Erase every record <strong>{erasing.handle}</strong> wrote to {project.name}? Their team notes,
                  decisions and hops disappear for everyone. This cannot be undone.
                </>
              }
              confirmLabel={`Erase records by ${erasing.handle}`}
              busy={act.busy}
              onConfirm={() => void erase(erasing)}
              onCancel={() => setErasing(null)}
            />
          )}
        </div>
      )}
    </section>
  );
}

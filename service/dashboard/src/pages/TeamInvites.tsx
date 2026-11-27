import { useState, type FormEvent } from 'react';
import { api, type TeamDetail, type TeamInvite } from '../api';
import { formatTime, useAction } from '../hooks';
import { CopyBlock } from '../widgets';
import { teamError } from './Teams';

/** A link the server returned once. It lives only in this component's state. */
function LinkOnce({ link, onDismiss }: { link: string; onDismiss: () => void }) {
  return (
    <div className="item">
      <h3>Invite link</h3>
      <p role="note" className="warning">
        This link is shown once. Copy it now. The invite email may not arrive, so send the link yourself if you need
        to.
      </p>
      <CopyBlock text={link} label="Copy invite link" />
      <button type="button" className="btn secondary" onClick={onDismiss}>
        Done
      </button>
    </div>
  );
}

/** Invite form and invite list for team admins. */
export function TeamInvites({ detail, reload }: { detail: TeamDetail; reload: () => void }) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'admin' | 'member'>('member');
  const [projectIds, setProjectIds] = useState<string[]>([]);
  const [invalid, setInvalid] = useState('');
  const [link, setLink] = useState('');
  const [notice, setNotice] = useState('');
  const create = useAction();
  const manage = useAction();

  async function submit(e: FormEvent) {
    e.preventDefault();
    const value = email.trim();
    const problem = /^\S+@\S+$/.test(value) ? '' : 'Enter the email address of the person you are inviting.';
    setInvalid(problem);
    setLink('');
    setNotice('');
    if (problem) return;
    let made = '';
    const ok = await create.run(
      async () => {
        made = (await api.createInvite(detail.team.id, value, role, projectIds)).link;
      },
      (err) => teamError(err, 'We could not create the invite. Try again.'),
    );
    if (ok) {
      setLink(made);
      setEmail('');
      setProjectIds([]);
      reload();
    }
  }

  async function act(invite: TeamInvite, action: 'revoke' | 'resend') {
    setLink('');
    setNotice('');
    let fresh: string | null = null;
    const ok = await manage.run(
      async () => {
        fresh = (await (action === 'revoke' ? api.revokeInvite(invite.id) : api.resendInvite(invite.id))).link;
      },
      (err) => teamError(err, `We could not ${action} that invite. Try again.`),
    );
    if (!ok) return;
    if (fresh) setLink(fresh);
    setNotice(action === 'revoke' ? `Revoked the invite for ${invite.email}.` : `Sent a new link to ${invite.email}.`);
    reload();
  }

  const message = invalid || create.error;
  const invites = detail.invites ?? [];
  return (
    <div>
      <form className="item" onSubmit={submit} noValidate aria-labelledby="invite-heading">
        <h2 id="invite-heading">Invite someone</h2>
        <div className="field">
          <label htmlFor="invite-email">Email address</label>
          <input
            id="invite-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="off"
            aria-invalid={message ? true : undefined}
            aria-describedby={message ? 'invite-error' : undefined}
          />
        </div>
        <div className="field">
          <label htmlFor="invite-role">Role</label>
          <select id="invite-role" value={role} onChange={(e) => setRole(e.target.value as 'admin' | 'member')}>
            <option value="member">member</option>
            <option value="admin">admin</option>
          </select>
        </div>
        {detail.projects.length > 0 && (
          <fieldset className="field choice">
            <legend>Projects they can join</legend>
            {detail.projects.map((p) => (
              <label key={p.id} className="radio">
                <input
                  type="checkbox"
                  checked={projectIds.includes(p.id)}
                  onChange={(e) =>
                    setProjectIds(e.target.checked ? [...projectIds, p.id] : projectIds.filter((x) => x !== p.id))
                  }
                />{' '}
                {p.name}
              </label>
            ))}
          </fieldset>
        )}
        {message && (
          <p id="invite-error" role="alert" className="error">
            {message}
          </p>
        )}
        {detail.pro === false && (
          <p id="invite-pro" role="note" className="warning">
            Invites need Pro on this team. Pro comes from the team or from one of its owners. Ask the maintainer for a
            preview grant.
          </p>
        )}
        <button
          type="submit"
          className="btn"
          disabled={create.busy || detail.pro === false}
          aria-describedby={detail.pro === false ? 'invite-pro' : undefined}
        >
          {create.busy ? 'Creating…' : 'Create invite'}
        </button>
      </form>

      {link && <LinkOnce link={link} onDismiss={() => setLink('')} />}
      <p role="status" className={notice ? 'notice' : 'sr-only'}>
        {notice}
      </p>
      {manage.error && (
        <p role="alert" className="error">
          {manage.error}
        </p>
      )}

      {invites.length === 0 ? (
        <p>No invites yet.</p>
      ) : (
        <div className="tablewrap" role="region" aria-label="Invites" tabIndex={0}>
          <table>
            <caption className="sr-only">Invites</caption>
            <thead>
              <tr>
                <th scope="col">Email</th>
                <th scope="col">Role</th>
                <th scope="col">Status</th>
                <th scope="col">Projects</th>
                <th scope="col">Expires</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {invites.map((i) => (
                <tr key={i.id}>
                  <th scope="row">{i.email}</th>
                  <td>{i.role}</td>
                  <td>
                    <span className={i.status === 'pending' || i.status === 'accepted' ? 'badge' : 'badge off'}>{i.status}</span>
                  </td>
                  <td>{i.projects.length ? i.projects.join(', ') : '—'}</td>
                  <td>{i.expires_at ? formatTime(i.expires_at) : '—'}</td>
                  <td>
                    {(i.status === 'pending' || i.status === 'expired') && (
                      <div className="actions">
                        <button type="button" className="btn secondary" disabled={manage.busy} onClick={() => void act(i, 'resend')}>
                          Resend <span className="sr-only">invite to {i.email}</span>
                        </button>
                        {i.status === 'pending' && (
                          <button type="button" className="btn secondary" disabled={manage.busy} onClick={() => void act(i, 'revoke')}>
                            Revoke <span className="sr-only">invite to {i.email}</span>
                          </button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

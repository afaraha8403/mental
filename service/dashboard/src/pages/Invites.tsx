import { useState, type FormEvent } from 'react';
import { api, type TeamInvite, type TeamProject } from '../api';
import { useAction } from '../hooks';
import { CopyBlock, Dialog } from '../ui';
import { teamError } from './Teams';

/** A link the server returned once. It lives only in this component's state. */
export function LinkOnce({ link, onDismiss }: { link: string; onDismiss: () => void }) {
  return (
    <div className="stack">
      <p role="note" className="warning">
        This link is shown once. Copy it now. The invite email may not arrive, so send the link yourself if you need to.
      </p>
      <CopyBlock text={link} label="Copy invite link" />
      <div className="btn-group">
        <button type="button" className="btn secondary" onClick={onDismiss}>
          Done
        </button>
      </div>
    </div>
  );
}

/**
 * Invite someone by email, in a dialog. An invite is a team invite: the person joins the team and, when
 * `project` is given, is also admitted to that project. Without `project` the admin may tick the projects.
 * The link comes back once, and the dialog shows it until the admin closes it.
 */
export function InviteDialog({
  open,
  onClose,
  onInvited,
  team,
  projects,
  project,
}: {
  open: boolean;
  onClose: () => void;
  onInvited: () => void;
  team: { id: string; name: string; pro: boolean | null };
  projects: TeamProject[];
  project?: { id: string; name: string };
}) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'admin' | 'member'>('member');
  const [projectIds, setProjectIds] = useState<string[]>([]);
  const [invalid, setInvalid] = useState('');
  const [link, setLink] = useState('');
  const create = useAction();

  function close() {
    setEmail('');
    setRole('member');
    setProjectIds([]);
    setInvalid('');
    setLink('');
    create.setError('');
    onClose();
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const value = email.trim();
    const problem = /^\S+@\S+$/.test(value) ? '' : 'Enter the email address of the person you are inviting.';
    setInvalid(problem);
    if (problem) return;
    let made = '';
    const ids = project ? [project.id] : projectIds;
    const ok = await create.run(
      async () => {
        made = (await api.createInvite(team.id, value, role, ids)).link;
      },
      (err) => teamError(err, 'We could not create the invite. Try again.'),
    );
    if (ok) {
      setLink(made);
      onInvited();
    }
  }

  const message = invalid || create.error;
  return (
    <Dialog open={open} title={project ? `Invite someone to ${project.name}` : `Invite someone to ${team.name}`} onClose={close}>
      {link ? (
        <LinkOnce link={link} onDismiss={close} />
      ) : (
        <form onSubmit={submit} noValidate aria-label="Invite someone">
          <p className="muted">
            {project
              ? `They join the team ${team.name} and get access to ${project.name}.`
              : `They join the team ${team.name}. Pick the projects they get notes from, or admit them to projects later.`}
          </p>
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
            <label htmlFor="invite-role">Role on the team</label>
            <select id="invite-role" value={role} onChange={(e) => setRole(e.target.value as 'admin' | 'member')}>
              <option value="member">Member</option>
              <option value="admin">Admin</option>
            </select>
          </div>
          {!project && projects.length > 0 && (
            <fieldset className="field choice">
              <legend>Projects they can join</legend>
              {projects.map((p) => (
                <label key={p.id} className="radio">
                  <input
                    type="checkbox"
                    checked={projectIds.includes(p.id)}
                    onChange={(e) => setProjectIds(e.target.checked ? [...projectIds, p.id] : projectIds.filter((x) => x !== p.id))}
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
          {team.pro === false && (
            <p id="invite-pro" role="note" className="warning">
              Invites need Pro on this team. Pro comes from the team or from one of its owners. Ask the maintainer for a preview grant.
            </p>
          )}
          <div className="btn-group">
            <button type="submit" className="btn" disabled={create.busy || team.pro === false} aria-describedby={team.pro === false ? 'invite-pro' : undefined}>
              {create.busy ? 'Creating…' : 'Create invite'}
            </button>
            <button type="button" className="btn secondary" onClick={close}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

/**
 * Resend and revoke for pending invites. `act` runs one of them; `notice`, `error` and `link` (a fresh link
 * the server may hand back) are for the page to show.
 */
export function useInviteActions(reload: () => void) {
  const [link, setLink] = useState('');
  const [notice, setNotice] = useState('');
  const manage = useAction();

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
  return { act, busy: manage.busy, error: manage.error, notice, link, dismissLink: () => setLink('') };
}

/** Resend (and, while pending, Revoke) buttons for one invite row. */
export function InviteButtons({ invite, busy, act }: { invite: TeamInvite; busy: boolean; act: (i: TeamInvite, a: 'revoke' | 'resend') => void }) {
  return (
    <>
      <button type="button" className="btn secondary" disabled={busy} onClick={() => act(invite, 'resend')}>
        Resend <span className="sr-only">invite to {invite.email}</span>
      </button>
      {invite.status === 'pending' && (
        <button type="button" className="btn secondary" disabled={busy} onClick={() => act(invite, 'revoke')}>
          Revoke <span className="sr-only">invite to {invite.email}</span>
        </button>
      )}
    </>
  );
}

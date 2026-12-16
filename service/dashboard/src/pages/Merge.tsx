import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api, ApiError, type MergePreview } from '../api';
import { describeError, useAction } from '../hooks';
import { Link, useRouter } from '../router';
import { useSession } from '../session';
import { LiveNotice, PageHeader, Section } from '../ui';
import { SignIn } from './Auth';

/** The word a person types to run the merge. */
export const MERGE_WORD = 'MERGE';

/** Settings → Data → "Merge another account into this one": asks the other account's inbox for a confirmation link. */
export function MergeAccount() {
  const [email, setEmail] = useState('');
  const [invalid, setInvalid] = useState('');
  const [sent, setSent] = useState(false);
  const { busy, error, run } = useAction();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSent(false);
    const value = email.trim();
    const problem = /^\S+@\S+$/.test(value) ? '' : 'Enter an email address.';
    setInvalid(problem);
    if (problem) return;
    const done = await run(
      () => api.startMerge(value),
      (err) =>
        err instanceof ApiError && err.status === 400
          ? 'Enter a valid email address.'
          : describeError(err, 'We could not start the merge. Try again.'),
    );
    if (done) {
      setSent(true);
      setEmail('');
    }
  }

  const message = invalid || error;
  return (
    <Section
      title="Merge another account into this one"
      description="Signed up twice? Enter an email address of the other account. We send that inbox a link. Open the link in this browser while you are signed in here, check what moves, and confirm. The other account is deleted and everything it held becomes part of this one."
      form={{ onSubmit: submit }}
    >
      <div className="field">
        <label htmlFor="merge-email">Email address of the other account</label>
        <input
          id="merge-email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoComplete="off"
          aria-invalid={message ? true : undefined}
          aria-describedby={message ? 'merge-error' : undefined}
        />
      </div>
      {message && (
        <p id="merge-error" role="alert" className="error">
          {message}
        </p>
      )}
      <LiveNotice
        message={
          sent ? 'Check that inbox. If the address belongs to another Mental account, it has a link that works for 15 minutes.' : ''
        }
      />
      <button type="submit" className="btn secondary" disabled={busy}>
        {busy ? 'Sending…' : 'Send the merge link'}
      </button>
    </Section>
  );
}

function Card({ title, wide, children }: { title: string; wide?: boolean; children: ReactNode }) {
  return (
    <section className={wide ? 'card' : 'card narrow'}>
      <PageHeader title={title} />
      {children}
    </section>
  );
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What moves, as lists a person can read before confirming. */
function MovesList({ preview, keeps }: { preview: MergePreview; keeps: string }) {
  const { from } = preview;
  return (
    <>
      <p>
        These move into <strong>{keeps}</strong>:
      </p>
      <ul className="list" aria-label="What moves">
        <li>
          <strong>{plural(from.emails.length, 'email address', 'email addresses')}:</strong>{' '}
          {from.emails.map((e) => e.email).join(', ') || 'none'}. Signing in with any of them opens this account.
        </li>
        <li>
          <strong>{plural(from.devices.length, 'device')}:</strong>{' '}
          {from.devices.map((d) => `${d.name}${d.revoked ? ' (revoked)' : ''}`).join(', ') || 'none'}. They keep working
          and become devices of this account.
        </li>
        <li>
          <strong>{plural(from.projects.length, 'project')}:</strong>{' '}
          {from.projects.map((p) => p.name).join(', ') || 'none'}. Their records are re-authored as yours.
        </li>
        <li>
          <strong>{plural(from.teams.length, 'team membership')}:</strong>{' '}
          {from.teams.length === 0
            ? 'none'
            : from.teams
                .map((t) => `${t.name} (${t.becomes === t.role ? t.role : `${t.role}, you keep ${t.becomes}`})`)
                .join(', ')}
          . Where both accounts are members, the higher role stays.
        </li>
        <li>
          <strong>{plural(from.entitlements, 'plan entitlement')}.</strong>
        </li>
      </ul>
      <p>
        Records that exist under both accounts are kept once. When a file has the same name but different content in
        both, both versions stay: the other account’s version gets <code>.merged-</code> and six letters in its file
        name.
      </p>
      <p role="note" className="warning">
        The other account is deleted and this cannot be undone. Its recovery code stops working and its browser sessions
        end.
        {from.invites_revoked > 0 ? ` ${plural(from.invites_revoked, 'pending invite')} to or from it will be revoked.` : ''}
      </p>
    </>
  );
}

/** /merge?token=…: shows exactly what moves and runs the merge after a typed confirmation. */
export function MergePage() {
  const { search } = useRouter();
  const token = new URLSearchParams(search).get('token') ?? '';
  const { state, refresh } = useSession();
  const [preview, setPreview] = useState<MergePreview | null>(null);
  const [problem, setProblem] = useState('');
  const [typed, setTyped] = useState('');
  const [result, setResult] = useState<{ emails: number; devices: number; projects: number; teams: number } | null>(null);
  const confirm = useAction();
  const signedIn = state.status === 'in';

  useEffect(() => {
    if (!signedIn || !token) return;
    let live = true;
    api.mergePreview(token).then(
      (p) => live && setPreview(p),
      (e: unknown) => {
        if (!live) return;
        if (e instanceof ApiError && e.status === 403) setProblem(e.message);
        else if (e instanceof ApiError && e.status === 410) setProblem('This merge link is invalid, expired or already used. Ask for a new one in Settings → Data.');
        else setProblem(describeError(e, 'We could not load this merge. Try again.'));
      },
    );
    return () => {
      live = false;
    };
  }, [signedIn, token]);

  if (state.status === 'loading')
    return (
      <p role="status" className="center">
        Loading…
      </p>
    );
  if (state.status === 'error')
    return (
      <Card title="Something went wrong">
        <p role="alert" className="error">
          {state.message}
        </p>
      </Card>
    );
  if (!token)
    return (
      <Card title="Merge link missing">
        <p>Open the link from the email exactly as it was sent, or ask for a new one in Settings → Data.</p>
        <div className="actions">
          <Link to="/settings/data" className="btn">
            Back to your account
          </Link>
        </div>
      </Card>
    );
  if (state.status === 'out')
    return (
      <>
        <Card title="Sign in to merge">
          <p>
            Sign in as the account you want to keep. After you sign in, open the merge link from the email again.
          </p>
        </Card>
        <SignIn returnToDevice={false} />
      </>
    );

  const keeps = state.me.account.emails.find((e) => e.is_primary)?.email ?? state.me.account.emails[0]?.email ?? 'this account';

  if (result)
    return (
      <Card title="Accounts merged">
        <p role="status">
          Done. {plural(result.emails, 'address', 'addresses')}, {plural(result.devices, 'device')},{' '}
          {plural(result.projects, 'project')} and {plural(result.teams, 'team membership')} now belong to{' '}
          <strong>{keeps}</strong>. Your computers keep syncing; each one notices the change on its next sync and
          re-reads its projects once.
        </p>
        <div className="actions">
          <Link to="/devices" className="btn">
            Go to your devices
          </Link>
        </div>
      </Card>
    );

  if (problem)
    return (
      <Card title="This merge cannot run here">
        <p role="alert" className="error">
          {problem}
        </p>
        <div className="actions">
          <Link to="/settings/data" className="btn secondary">
            Back to your account
          </Link>
        </div>
      </Card>
    );

  if (!preview)
    return (
      <p role="status" className="center">
        Loading what would move…
      </p>
    );

  async function run(e: FormEvent) {
    e.preventDefault();
    if (typed !== MERGE_WORD) return;
    let merged: { emails: number; devices: number; projects: number; teams: number } | null = null;
    const done = await confirm.run(
      async () => {
        const r = await api.confirmMerge(token);
        merged = r.merged;
      },
      (err) =>
        err instanceof ApiError && err.status === 409
          ? err.message
          : err instanceof ApiError && err.status === 410
            ? 'This merge link is invalid, expired or already used. Ask for a new one in Settings → Data.'
            : err instanceof ApiError && err.status === 500
              ? 'The merge stopped part-way and nothing is lost. Press the button again to finish it with the same link.'
              : describeError(err, 'We could not run the merge. Press the button again to retry.'),
    );
    if (done && merged) {
      setResult(merged);
      await refresh();
    }
  }

  return (
    <Card title="Merge accounts" wide>
      <MovesList preview={preview} keeps={keeps} />
      <form onSubmit={run} noValidate>
        <div className="field">
          <label htmlFor="confirm-merge">Type {MERGE_WORD} to confirm</label>
          <input
            id="confirm-merge"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
          />
        </div>
        {confirm.error && (
          <p role="alert" className="error">
            {confirm.error}
          </p>
        )}
        <div className="btn-group">
          <button type="submit" className="btn danger" disabled={confirm.busy || typed !== MERGE_WORD}>
            {confirm.busy ? 'Merging…' : 'Merge accounts'}
          </button>
          <Link to="/settings/data" className="btn secondary">
            Cancel
          </Link>
        </div>
      </form>
    </Card>
  );
}

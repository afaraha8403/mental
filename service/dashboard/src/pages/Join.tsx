import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, type AcceptResult, type InviteSummary, type JoinTarget } from '../api';
import { describeError, formatTime, setReturnTo, useAction } from '../hooks';
import { Link } from '../router';
import { useSession } from '../session';
import { CopyBlock, LoadError, Notice, PageHeader, Steps } from '../ui';
import { Tabs } from '../widgets';
import { GitHubSignIn } from './Auth';

const TICKET_MINUTES = 30;

/** The four stages of joining a team's project; `JoinSteps` marks the current one. */
function JoinSteps({ current }: { current: number }) {
  return (
    <Steps
      label="Joining steps"
      current={current}
      steps={['Sign in', 'Accept', 'Install Mental', <>Run <code>mental join</code> in the repository</>]}
    />
  );
}

// A normalized origin as the server stores it: host/path, nothing else. Anything
// looser (spaces, quotes, backticks, schemes, userinfo) is admin-chosen text that
// could steer a coding agent or a shell, so it is never put into a command or prompt.
const SAFE_ORIGIN = /^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(?::\d{1,5})?(?:\/[A-Za-z0-9._~-]+){1,4}$/i;

/** Returns the origin when it is a strict host/path, else null. */
export function safeOrigin(origin: string): string | null {
  return SAFE_ORIGIN.test(origin) ? origin : null;
}

/** `git clone` line for a strict host/path origin such as `github.com/balacode/mental`, or null for anything else. */
export function cloneCommand(origin: string): string | null {
  const safe = safeOrigin(origin);
  return safe ? `git clone https://${safe.replace(/\.git$/, '')}.git` : null;
}

/**
 * The commands and agent prompt for one join ticket. Exported so tests pin the exact text.
 * The prompt never contains a project name (an admin chooses it); it names an origin only when it is a strict host/path.
 */
export function joinCommands(ticket: string, origins: string[]) {
  const npx = `npx -y @balacode/mental@latest join ${ticket}`;
  const origin = origins.map(safeOrigin).find((o): o is string => o !== null);
  const where = origin ? `a clone of the repository at ${origin}` : "the project's repository";
  return {
    have: `mental join ${ticket}`,
    nodeCheck: 'node -v',
    npx,
    install: ['npm i -g @balacode/mental', 'mental install', `mental join ${ticket}`],
    prompt: `In ${where}, run \`${npx}\` and follow its instructions.`,
  };
}

function ConnectComputer({ result, expiresAt }: { result: AcceptResult; expiresAt: number }) {
  const c = joinCommands(result.join_ticket, result.projects.flatMap((p) => p.origins));
  return (
    <section className="card">
      <PageHeader title="Connect your computer" />
      <JoinSteps current={3} />
      <Notice tone="success">You joined {result.team.name ?? 'the team'}.</Notice>
      {result.projects.length === 0 ? (
        <p>No projects were shared with this invite yet. A team admin can admit you to one.</p>
      ) : (
        <>
          <p>
            This join code expires in {TICKET_MINUTES} minutes (at{' '}
            <time dateTime={new Date(expiresAt).toISOString()}>{formatTime(expiresAt)}</time>) and works once. Keep it
            private.
          </p>
          <ul className="plain">
            {result.projects.map((p) => (
              <ProjectOrigin key={p.id} project={p} />
            ))}
          </ul>
          <p>Install Mental if you do not have it, then run <code>mental join</code> in the project&apos;s repository. Pick the option that matches your computer.</p>
          <Tabs
            label="How to connect"
            tabs={[
              {
                id: 'have',
                label: 'I have Mental',
                content: (
                  <div>
                    <p>
                      Run this inside the project&apos;s repository. It opens a page to approve this computer, then
                      links the repository.
                    </p>
                    <CopyBlock text={c.have} label="Copy command" />
                  </div>
                ),
              },
              {
                id: 'install',
                label: "I don't have Mental yet",
                content: (
                  <div>
                    <p>
                      Mental needs Node.js 22.13 or newer. Check yours first:
                    </p>
                    <CopyBlock text={c.nodeCheck} label="Copy node check" />
                    <p>
                      Then run Mental once, with no install, inside the project&apos;s repository:
                    </p>
                    <CopyBlock text={c.npx} label="Copy npx command" />
                    <p>Or install it for good, then join:</p>
                    {c.install.map((line) => (
                      <CopyBlock key={line} text={line} label={`Copy ${line.split(' ').slice(0, 2).join(' ')}`} />
                    ))}
                  </div>
                ),
              },
              {
                id: 'agent',
                label: 'Let my agent do it',
                content: (
                  <div>
                    <p>Paste this into your coding agent (Claude Code, Cursor, Copilot, Codex):</p>
                    <CopyBlock text={c.prompt} label="Copy prompt" />
                  </div>
                ),
              },
            ]}
          />
        </>
      )}
      <div className="actions">
        <Link to="/" className="btn secondary">
          Go to the dashboard
        </Link>
      </div>
    </section>
  );
}

function ProjectOrigin({ project }: { project: JoinTarget }) {
  return (
    <li className="item">
      <h2>{project.name}</h2>
      {project.origins.length === 0 ? (
        <p className="muted">No repository origin is set for this project.</p>
      ) : (
        <ul className="plain">
          {project.origins.map((o) => {
            const clone = cloneCommand(o);
            return (
              <li key={o}>
                <span className="muted">Repository: </span>
                <span className="mono">{o}</span>
                {clone && <CopyBlock text={clone} label="Copy clone command" />}
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}

function Summary({ invite }: { invite: InviteSummary }) {
  return (
    <dl className="facts">
      <dt>Team</dt>
      <dd>{invite.team_name}</dd>
      <dt>Invited by</dt>
      <dd>{invite.inviter_handle}</dd>
      <dt>Invite for</dt>
      <dd className="mono">{invite.email_masked}</dd>
      <dt>Projects</dt>
      <dd>{invite.projects.length ? invite.projects.join(', ') : 'None yet'}</dd>
    </dl>
  );
}

type Stage = { step: 'summary' } | { step: 'mismatch' } | { step: 'gone' } | { step: 'done'; result: AcceptResult; expiresAt: number };

/** `/join/:code`: show the invite, sign in as the invited address, accept, then "Connect your computer". */
export function JoinPage({ code }: { code: string }) {
  const { state, expire, refresh } = useSession();
  const [load, setLoad] = useState<{ kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'unknown' } | { kind: 'ready'; invite: InviteSummary }>(
    code ? { kind: 'loading' } : { kind: 'unknown' },
  );
  const [stage, setStage] = useState<Stage>({ step: 'summary' });
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [tick, setTick] = useState(0);
  const accept = useAction();
  const signIn = useAction();
  const leave = useAction();

  useEffect(() => {
    if (!code) return;
    let live = true;
    api.inviteSummary(code).then(
      (invite) => live && setLoad({ kind: 'ready', invite }),
      (e: unknown) => {
        if (!live) return;
        if (e instanceof ApiError && e.status === 404) setLoad({ kind: 'unknown' });
        else setLoad({ kind: 'error', message: describeError(e, 'We could not load this invite. Try again in a moment.') });
      },
    );
    return () => {
      live = false;
    };
  }, [code, tick]);

  const invite = load.kind === 'ready' ? load.invite : null;
  const title =
    stage.step === 'done'
      ? 'Connect your computer'
      : stage.step === 'mismatch'
        ? 'This invite is for another address'
        : stage.step === 'gone' || load.kind === 'unknown'
          ? 'Invite not available'
          : invite && invite.status !== 'pending'
            ? 'Invite not available'
            : sent
              ? 'Check your email'
              : invite
                ? `Join ${invite.team_name}`
                : 'Team invite';
  const h1 = <PageHeader title={title} />;

  if (stage.step === 'done') return <ConnectComputer result={stage.result} expiresAt={stage.expiresAt} />;

  if (load.kind === 'loading' || state.status === 'loading')
    return (
      <p role="status" className="center">
        Loading…
      </p>
    );

  if (load.kind === 'unknown')
    return (
      <section className="card narrow">
        {h1}
        <p role="alert">This invite link is not valid. Check that you copied the whole link, or ask for a new invite.</p>
        <div className="actions">
          <Link to="/" className="btn secondary">
            Go to the dashboard
          </Link>
        </div>
      </section>
    );

  if (load.kind === 'error')
    return (
      <section className="card narrow">
        {h1}
        <LoadError message={load.message} onRetry={() => setTick((n) => n + 1)} />
      </section>
    );

  const inv = load.invite;
  const unavailable = (why: string) => (
    <section className="card narrow">
      {h1}
      <p role="alert">
        {why} Ask {inv.inviter_handle} for a new invite.
      </p>
      <div className="actions">
        <Link to="/" className="btn secondary">
          Go to the dashboard
        </Link>
      </div>
    </section>
  );

  if (stage.step === 'gone') return unavailable('This invite has expired or was revoked.');
  if (inv.status === 'expired') return unavailable('This invite has expired.');
  if (inv.status === 'revoked') return unavailable('This invite was revoked.');
  if (inv.status === 'accepted') return unavailable('This invite was already used.');

  async function signOut() {
    if (
      await leave.run(
        () => api.logout(),
        'We could not sign you out. Try again.',
      )
    ) {
      setStage({ step: 'summary' });
      expire();
    }
  }

  if (stage.step === 'mismatch') {
    const signedInAs =
      state.status === 'in' ? (state.me.account.emails.find((m) => m.is_primary) ?? state.me.account.emails[0])?.email : undefined;
    return (
      <section className="card narrow">
        {h1}
        <p role="alert">
          This invite is for <strong>{inv.email_masked}</strong>
          {signedInAs ? (
            <>
              , but you are signed in as <strong>{signedInAs}</strong>
            </>
          ) : null}
          . An invite only works for the address it was sent to. Sign out, then sign in with that address.
        </p>
        {leave.error && (
          <p role="alert" className="error">
            {leave.error}
          </p>
        )}
        <div className="actions">
          <button type="button" className="btn" disabled={leave.busy} onClick={() => void signOut()}>
            Sign out
          </button>
        </div>
      </section>
    );
  }

  async function doAccept() {
    let result: AcceptResult | null = null;
    const ok = await accept.run(
      async () => {
        result = await api.acceptInvite(code);
      },
      (e) => {
        if (e instanceof ApiError && e.code === 'email_mismatch') {
          setStage({ step: 'mismatch' });
          return '';
        }
        if (e instanceof ApiError && (e.status === 410 || e.code === 'gone')) {
          setStage({ step: 'gone' });
          return '';
        }
        return describeError(e, 'We could not accept the invite. Try again in a moment.');
      },
    );
    if (ok && result) {
      const r: AcceptResult = result;
      setStage({ step: 'done', result: r, expiresAt: r.expires_at ?? Date.now() + TICKET_MINUTES * 60_000 });
    }
  }

  async function sendLink(e: FormEvent) {
    e.preventDefault();
    const value = email.trim();
    if (!value) {
      signIn.setError('Enter the email address this invite was sent to.');
      return;
    }
    setReturnTo(`/join/${code}`);
    if (await signIn.run(() => api.login(value), (err) => (err instanceof ApiError && err.status === 400 ? 'Enter a valid email address.' : describeError(err, 'Something went wrong. Try again in a moment.')))) {
      setSent(true);
    }
  }

  if (state.status === 'in') {
    const signedInAs = (state.me.account.emails.find((m) => m.is_primary) ?? state.me.account.emails[0])?.email;
    return (
      <section className="card narrow">
        {h1}
        <JoinSteps current={2} />
        <Summary invite={inv} />
        {signedInAs && (
          <p>
            Signed in as <strong>{signedInAs}</strong>.
          </p>
        )}
        {accept.error && (
          <p role="alert" className="error">
            {accept.error}
          </p>
        )}
        <div className="actions">
          <button type="button" className="btn" disabled={accept.busy} onClick={() => void doAccept()}>
            {accept.busy ? 'Accepting…' : 'Accept invite'}
          </button>
        </div>
      </section>
    );
  }

  if (state.status === 'error')
    return (
      <section className="card narrow">
        {h1}
        <LoadError message={state.message} onRetry={() => void refresh()} />
      </section>
    );

  if (sent)
    return (
      <section className="card narrow">
        {h1}
        <JoinSteps current={1} />
        <p role="status">
          If that is the address on this invite, a sign-in link is on its way. It works once and expires in 15 minutes.
          Open it in this browser, and you will come back to this invite.
        </p>
        <div className="actions">
          <button type="button" className="btn secondary" onClick={() => setSent(false)}>
            Use a different email
          </button>
        </div>
      </section>
    );

  return (
    <section className="card narrow">
      {h1}
      <JoinSteps current={1} />
      <Summary invite={inv} />
      <p className="muted">
        This invite works only for {inv.email_masked}. A different address cannot accept it.
      </p>
      <GitHubSignIn returnTo={`/join/${code}`} />
      <p className="or">or</p>
      <form onSubmit={sendLink} noValidate>
        <div className="field">
          <label htmlFor="join-email">Email address</label>
          <input
            id="join-email"
            type="email"
            autoComplete="email"
            inputMode="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={signIn.error ? true : undefined}
            aria-describedby={signIn.error ? 'join-email-error' : undefined}
          />
        </div>
        {signIn.error && (
          <p id="join-email-error" role="alert" className="error">
            {signIn.error}
          </p>
        )}
        <button type="submit" className="btn" disabled={signIn.busy}>
          {signIn.busy ? 'Sending…' : `Sign in as ${inv.email_masked}`}
        </button>
      </form>
    </section>
  );
}

import type { NoteKind } from '../api';
import { icons } from '../icons';
import { KindIcon } from '../notes';
import { Link, useRouter } from '../router';
import { Notice, CardHeader } from '../ui';

/** Builds the server address that starts GitHub sign-in and returns to `returnTo` afterwards. */
export function githubStartUrl(returnTo: string): string {
  return `/auth/github/start?return_to=${encodeURIComponent(returnTo)}`;
}

/** "Continue with GitHub" link plus the one line that says what Mental reads from GitHub. */
export function GitHubSignIn({ returnTo }: { returnTo: string }) {
  return (
    <div className="github-signin">
      <div className="btn-group stretch">
        <a className="btn" href={githubStartUrl(returnTo)}>
          {icons.github}
          Continue with GitHub
        </a>
      </div>
      <p className="muted">Mental reads your repository names, your permission on them, and your email address. It does not ask GitHub for your code.</p>
      <p className="muted">
        When you continue, you accept the <a href="https://getmental.dev/terms">Terms and Conditions</a>. The <a href="https://getmental.dev/privacy">Privacy notice</a> says what we store and
        who can read it.
      </p>
    </div>
  );
}

/** The signed-out page. GitHub is the only way in, for new and existing accounts. `returnTo` opens afterwards. */
export function SignIn({ returnTo }: { returnTo: string }) {
  const { search } = useRouter();
  const deleted = new URLSearchParams(search).get('deleted');
  return (
    <div className="welcome">
      <section className="welcome-form">
        <CardHeader title="Sign in" />
        <p className="welcome-text">Pick up any project where you, your team or an agent left it.</p>
        {deleted && (
          <Notice tone="success">
            {deleted === 'soon' ? 'Your account is closed. We could not delete all of its data right away. We try again every hour until it is done.' : 'Your account and its data were deleted.'}
          </Notice>
        )}
        {returnTo === '/device' ? <p className="muted">Sign in first, then approve your device.</p> : <p className="muted">Your Mental notes on all your computers, and shared with the people who work on the same repository.</p>}
        <GitHubSignIn returnTo={returnTo} />
      </section>
      <Example />
    </div>
  );
}

const EXAMPLE: { kind: NoteKind; title: string; text: string; by: string }[] = [
  { kind: 'hop', title: 'Found the double charge', text: 'Two clicks sent two requests, 90 ms apart.', by: 'Ada, with Claude Code' },
  { kind: 'decision', title: 'Use idempotency keys for payments', text: 'A key for each page load. The server keeps the answer for 24 hours.', by: 'Ada, with Claude Code' },
  { kind: 'attention', title: 'Who owns the refund webhook?', text: 'Two services answer it now. One of them must go.', by: 'Ben, with Cursor' },
];

/** What the app shows for a small project. It is a picture, so a screen reader skips it. */
function Example() {
  return (
    <div className="welcome-show" aria-hidden="true">
      <div className="example">
        <div className="pick-up">
          <p className="overline">
            {icons.next}
            Pick up here
          </p>
          <p className="pick-up-text">Add the key to the mobile app, then remove the fallback.</p>
        </div>
        {EXAMPLE.map((n) => (
          <div key={n.title} className="entry">
            <KindIcon kind={n.kind} />
            <span className="entry-main">
              <span className="entry-title">{n.title}</span>
              <span className="entry-text">{n.text}</span>
              <span className="example-by">{n.by}</span>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

const GITHUB_ERRORS: Record<string, { title: string; text: string }> = {
  github_unavailable: {
    title: 'GitHub did not answer',
    text: 'We could not reach GitHub to finish signing you in. Wait a minute, then try again.',
  },
  state_invalid: {
    title: 'This sign-in expired',
    text: 'The sign-in started too long ago, in another browser, or was already used. Start again from this browser.',
  },
  denied: {
    title: 'GitHub sign-in cancelled',
    text: 'You did not authorize Mental on GitHub, so nothing changed. Start again when you are ready.',
  },
  account_unavailable: {
    title: 'This account is not available',
    text: 'The Mental account of this GitHub user was deleted. Contact support if this is unexpected.',
  },
};

/** Landing page for a GitHub sign-in that did not finish. The server sends `?error=<code>`. */
export function GitHubDone() {
  const { search } = useRouter();
  const known = GITHUB_ERRORS[new URLSearchParams(search).get('error') ?? ''] ?? {
    title: 'GitHub sign-in did not finish',
    text: 'Something went wrong. Start again from this browser.',
  };
  return (
    <section className="card narrow">
      <CardHeader title={known.title} />
      <p role="alert">{known.text}</p>
      <div className="actions">
        <Link to="/" className="btn">
          {icons.back}
          Back to Mental
        </Link>
      </div>
    </section>
  );
}

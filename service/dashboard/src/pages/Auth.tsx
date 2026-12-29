import { icons } from '../icons';
import { Link, useRouter } from '../router';
import { Notice, PageHeader } from '../ui';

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
    <section className="card narrow">
      <PageHeader title="Sign in" eyebrow="Mental Pro" description="Your Mental notes on all your computers, and shared with the people who work on the same repository." />
      {deleted && (
        <Notice tone="success">
          {deleted === 'soon' ? 'Your account is closed. We could not delete all of its data right away. We try again every hour until it is done.' : 'Your account and its data were deleted.'}
        </Notice>
      )}
      {returnTo === '/device' && <p className="muted">Sign in first, then approve your device.</p>}
      <GitHubSignIn returnTo={returnTo} />
    </section>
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
      <PageHeader title={known.title} />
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

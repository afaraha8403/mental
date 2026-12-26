import type { ReactNode } from 'react';

function Line({ children }: { children: ReactNode }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

/** The line icons of the app, in the style of the website's icons. All are decoration: the text beside them carries the name. */
export const icons = {
  repositories: (
    <Line>
      <path d="M12 6.5C10 5 7 4.5 3.5 4.5v13.5c3.5 0 6.5.5 8.5 2 2-1.5 5-2 8.5-2V4.5C17 4.5 14 5 12 6.5Zm0 0V20" />
    </Line>
  ),
  teams: (
    <Line>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 19.5c.4-3.6 3-5.5 6.5-5.5s6.1 1.9 6.5 5.5M15.5 4.9a3.5 3.5 0 0 1 0 6.2M18 14.6c2 .7 3.2 2.4 3.5 4.9" />
    </Line>
  ),
  devices: (
    <Line>
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M9 20h6M12 16v4" />
    </Line>
  ),
  settings: (
    <Line>
      <path d="M4 7h9M19 7h1M4 17h1M11 17h9" />
      <circle cx="16" cy="7" r="2.5" />
      <circle cx="8" cy="17" r="2.5" />
    </Line>
  ),
  menu: (
    <Line>
      <path d="M4 7h16M4 12h16M4 17h16" />
    </Line>
  ),
  close: (
    <Line>
      <path d="M6 6l12 12M18 6L6 18" />
    </Line>
  ),
  copy: (
    <Line>
      <rect x="8" y="8" width="12" height="12" rx="2" />
      <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
    </Line>
  ),
  moon: (
    <Line>
      <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" />
    </Line>
  ),
  sun: (
    <Line>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4" />
    </Line>
  ),
  github: (
    <svg className="icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
    </svg>
  ),
};

/** The Mental logo in the colours of the current theme. */
export function Logo() {
  const lobe = (
    <>
      <path fill="currentColor" d="M30 12a9 9 0 0 0-17.8-1.7A12 12 0 0 0 5 27a13 13 0 0 0 2.5 21.5A12 12 0 0 0 30 51Z" />
      <path className="logo-line" strokeWidth="3.5" strokeLinecap="round" d="M15 16c0 5 3 8 8 8m-12 7c6 0 10 4 10 10v2m-8 4c0-3 2-6 8-6" />
    </>
  );
  return (
    <svg viewBox="0 0 64 64" fill="none" aria-hidden="true">
      <g className="logo-ink">{lobe}</g>
      <g className="logo-accent" transform="translate(64) scale(-1 1)">
        {lobe}
      </g>
    </svg>
  );
}

import type { ReactNode } from 'react';

const sign = (text: string): ReactNode => (
  <span className="emoji" aria-hidden="true">
    {text}
  </span>
);

/**
 * The signs of the kinds of notes, the same as in the CLI (bin/lib/output.mjs). Everything else has a line icon from
 * icons.tsx. All are decoration: the text beside them carries the name.
 */
export const emoji = {
  journal: sign('📓'),
  decision: sign('🎯'),
  attention: sign('🚦'),
  note: sign('📝'),
};

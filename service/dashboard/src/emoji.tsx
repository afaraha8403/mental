import type { ReactNode } from 'react';

const sign = (text: string): ReactNode => (
  <span className="emoji" aria-hidden="true">
    {text}
  </span>
);

/**
 * The signs of things, the same as in the CLI (bin/lib/output.mjs) and in its local dashboard. An action has a line icon
 * from icons.tsx instead. All are decoration: the text beside them carries the name.
 */
export const emoji = {
  journal: sign('📓'),
  decision: sign('🎯'),
  attention: sign('🚦'),
  note: sign('📝'),
  home: sign('🧭'),
  notes: sign('📚'),
  repository: sign('📁'),
  device: sign('💻'),
  settings: sign('⚙️'),
  time: sign('⏱️'),
  search: sign('🔎'),
  sync: sign('🔄'),
  command: sign('⚡'),
  plan: sign('🧾'),
  data: sign('📦'),
  security: sign('🛡️'),
  team: sign('👥'),
  person: sign('👤'),
  notice: sign('📬'),
  tag: sign('🏷️'),
};

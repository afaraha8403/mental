import { useSyncExternalStore } from 'react';

type Theme = 'light' | 'dark';

const listeners = new Set<() => void>();
const current = (): Theme => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');

function toggle() {
  const next = current() === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  for (const tell of listeners) tell();
  try {
    localStorage.setItem('mental-theme', next);
  } catch {
    // Without storage the choice lasts until the page reloads.
  }
}

function subscribe(tell: () => void) {
  listeners.add(tell);
  return () => void listeners.delete(tell);
}

/** The colour theme and the function that changes it. Light until the person chooses; the website works the same way. */
export const useTheme = (): [Theme, () => void] => [useSyncExternalStore(subscribe, current), toggle];

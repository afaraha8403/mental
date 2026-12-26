import { useState } from 'react';

type Theme = 'light' | 'dark';

/** The colour theme and the function that changes it. Light until the person chooses; the website works the same way. */
export function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(() => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'));
  return [
    theme,
    () => {
      const next = theme === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = next;
      setTheme(next);
      try {
        localStorage.setItem('mental-theme', next);
      } catch {
        // Without storage the choice lasts until the page reloads.
      }
    },
  ];
}

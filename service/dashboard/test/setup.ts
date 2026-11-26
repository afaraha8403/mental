import '@testing-library/jest-dom/vitest';
import { afterEach, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  if (typeof document !== 'undefined') {
    localStorage.clear();
    document.title = '';
  }
});

import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const target = 'http://127.0.0.1:8787';

export default defineConfig({
  plugins: [react()],
  build: {
    // The service Worker serves this directory as its static assets.
    outDir: fileURLToPath(new URL('../public', import.meta.url)),
    emptyOutDir: true,
  },
  server: {
    // Run against `wrangler dev`. Dev server only; never part of the bundle.
    proxy: { '/v1': target, '/auth': { target, bypass: (req) => (req.method === 'GET' ? '/index.html' : undefined) } },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['test/setup.ts'],
  },
});

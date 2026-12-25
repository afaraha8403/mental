// @ts-check
import {defineConfig} from 'astro/config';
import react from '@astrojs/react';
import sitemap from '@astrojs/sitemap';
import {satteri} from '@astrojs/markdown-satteri';
import {docLinksPlugin} from './remark-doc-links.mjs';
import {latestVersion} from './scripts/latest-version.mjs';

// The site shows the latest npm release, resolved once per build.
const {version: MENTAL_VERSION} = await latestVersion();

export default defineConfig({
  site: 'https://getmental.dev',
  trailingSlash: 'never',
  output: 'static',
  compressHTML: true,
  integrations: [
    react(),
    sitemap({
      filter: (page) =>
        !page.includes('/404') && !page.endsWith('/privacy') && !page.endsWith('/terms'),
    }),
  ],
  markdown: {
    processor: satteri({
      mdastPlugins: [docLinksPlugin],
    }),
  },
  vite: {
    define: {
      __MENTAL_VERSION__: JSON.stringify(MENTAL_VERSION),
    },
    // Root package.json lives one directory up; the site version is imported from it.
    server: {
      fs: {
        allow: ['..'],
      },
    },
    ssr: {
      noExternal: [
        '@astryxdesign/core',
        '@astryxdesign/theme-neutral',
        '@stylexjs/stylex',
        '@heroicons/react',
      ],
    },
  },
});

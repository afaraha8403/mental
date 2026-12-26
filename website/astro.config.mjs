// @ts-check
import {defineConfig} from 'astro/config';
import react from '@astrojs/react';
import sitemap from '@astrojs/sitemap';
import {satteri} from '@astrojs/markdown-satteri';
import {docMarkdownPlugin, pictureSizes} from './doc-markdown.mjs';
import {latestVersion} from './scripts/latest-version.mjs';

// The site shows the latest npm release, resolved once per build.
const {version: MENTAL_VERSION} = await latestVersion();
const sizes = await pictureSizes();

export default defineConfig({
  site: 'https://getmental.dev',
  trailingSlash: 'never',
  output: 'static',
  compressHTML: true,
  // `/docs/install` is served as it is. A folder with an index.html costs a redirect on every link.
  build: {format: 'file'},
  integrations: [
    react(),
    sitemap({
      filter: (page) =>
        !page.includes('/404') && !page.endsWith('/privacy') && !page.endsWith('/terms'),
    }),
  ],
  markdown: {
    // Colors come from the theme (`--astro-code-*` in global.css), so code follows light and dark.
    shikiConfig: {theme: 'css-variables'},
    processor: satteri({
      mdastPlugins: [() => docMarkdownPlugin(sizes)],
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

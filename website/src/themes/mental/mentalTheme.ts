import {defineTheme} from '@astryxdesign/core/theme';
import {neutralTheme} from '@astryxdesign/theme-neutral';

/** Mental uses cobalt for actions and a high-contrast ink for reading. */
export const mentalTheme = defineTheme({
  name: 'mental',
  extends: neutralTheme,
  typography: {
    scale: {base: 14, ratio: 1.2},
    body: {
      family: 'Inter',
      fallbacks:
        'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    },
    heading: {weight: 'semibold', weights: {1: 'bold', 2: 'bold', 3: 'semibold'}},
    code: {
      family: 'JetBrains Mono',
      fallbacks: 'ui-monospace, Menlo, Consolas, monospace',
    },
  },
  radius: {base: 6, multiplier: 1.25},
  motion: {
    fast: 140,
    medium: 200,
    slow: 400,
    ratio: 0.75,
    easing: 'cubic-bezier(0.2, 0, 0, 1)',
  },
  tokens: {
    '--color-accent': ['#244bea', '#9bb5ff'],
    '--color-on-accent': ['#ffffff', '#0b1533'],
    '--color-text-accent': ['#2044d8', '#aac1ff'],
    '--color-icon-accent': ['#2044d8', '#aac1ff'],
    '--color-background-body': ['#f9faf6', '#0d1120'],
    '--color-background-surface': ['#ffffff', '#101525'],
    '--color-background-card': ['#ffffff', '#101525'],
    '--color-background-muted': ['#eef1f8', '#171d31'],
    '--color-background-popover': ['#ffffff', '#1a2138'],
    '--color-text-primary': ['#121932', '#f3f5ff'],
    '--color-text-secondary': ['#424d68', '#bec6df'],
    '--color-border': ['#d7ddea', '#303952'],
    '--color-border-emphasized': ['#acb7d0', '#515e7b'],
    '--focus-outline-color': ['#2044d8', '#aac1ff'],
    '--color-success': ['#006841', '#34d399'],
    '--color-warning': ['#974600', '#f59e0b'],
    '--color-error': ['#e11d48', '#fb7185'],
    '--shadow-low':
      '0 1px 2px light-dark(rgba(24, 24, 27, 0.06), rgba(0, 0, 0, 0.4))',
    '--shadow-med':
      '0 4px 12px -2px light-dark(rgba(24, 24, 27, 0.1), rgba(0, 0, 0, 0.55)), 0 2px 4px -2px light-dark(rgba(24, 24, 27, 0.06), rgba(0, 0, 0, 0.4))',
    '--shadow-high':
      '0 24px 64px -12px light-dark(rgba(24, 24, 27, 0.28), rgba(0, 0, 0, 0.7)), 0 8px 20px -8px light-dark(rgba(24, 24, 27, 0.12), rgba(0, 0, 0, 0.5))',
    '--radius-inner': '6px',
    '--radius-element': '10px',
    '--radius-container': '14px',
    '--radius-page': '20px',
    '--font-family-body':
      'Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    '--font-family-heading':
      'Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    '--font-family-code':
      '"JetBrains Mono", ui-monospace, Menlo, Consolas, monospace',
  },
  localTokens: {
    '--terminal-bg': '#0d1120',
    '--terminal-bar': '#1a2138',
    '--terminal-ink': '#f3f5ff',
    '--terminal-muted': '#bec6df',
    '--terminal-label': '#aac1ff',
    '--terminal-prompt': '#72ebbd',
    '--terminal-red': '#ff685e',
    '--terminal-yellow': '#ffc047',
    '--terminal-green': '#42ce64',
    '--color-categorical-teal-text': ['#244bea', '#9bb5ff'],
    '--color-categorical-pink-text': ['#a31a60', '#f472b6'],
    '--color-categorical-blue-text': ['#1757a2', '#38bdf8'],
    '--color-categorical-orange-text': ['#974600', '#f59e0b'],
    '--color-categorical-green-text': ['#006841', '#10b981'],
    '--color-text-tertiary': ['#53607b', '#a7b2cf'],
    '--font-display': 'Georgia, "Times New Roman", serif',
    '--bg': ['#f9faf6', '#0d1120'],
    '--bg-canvas': ['#eef1f8', '#171d31'],
    '--bg-surface': ['#ffffff', '#101525'],
    '--bg-elevated': ['#ffffff', '#1a2138'],
    '--bg-sunken': ['#eef1f8', '#171d31'],
    '--border-default': ['#d7ddea', '#303952'],
    '--border-subtle': ['#ececef', '#1b1b20'],
    '--border-strong': ['#acb7d0', '#515e7b'],
    '--ink-primary': ['#121932', '#f3f5ff'],
    '--ink-secondary': ['#424d68', '#bec6df'],
    '--ink-muted': ['#53607b', '#a7b2cf'],
    '--accent': ['#244bea', '#9bb5ff'],
    '--accent-ink': ['#2044d8', '#aac1ff'],
    '--accent-soft': ['rgba(36, 75, 234, 0.1)', 'rgba(155, 181, 255, 0.14)'],
    '--on-accent': ['#ffffff', '#0b1533'],
    '--k-decision': ['#1757a2', '#38bdf8'],
    '--k-attention': ['#974600', '#f59e0b'],
    '--k-note': ['#006841', '#10b981'],
    '--k-journal': ['#a31a60', '#f472b6'],
    '--radius-sm': '6px',
    '--radius-md': '10px',
    '--radius-lg': '14px',
    '--radius-xl': '20px',
  },
  components: {
    button: {
      base: {
        borderRadius: 'var(--radius-element)',
      },
    },
    card: {
      base: {
        borderRadius: 'var(--radius-element)',
        boxShadow: 'var(--shadow-low)',
      },
    },
  },
});

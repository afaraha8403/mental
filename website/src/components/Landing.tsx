import {AppShell} from '@astryxdesign/core/AppShell';
import {Button} from '@astryxdesign/core/Button';
import {Code} from '@astryxdesign/core/Code';
import {Collapsible, CollapsibleGroup} from '@astryxdesign/core/Collapsible';
import {Grid} from '@astryxdesign/core/Grid';
import {Heading} from '@astryxdesign/core/Heading';
import {HStack} from '@astryxdesign/core/HStack';
import {Icon} from '@astryxdesign/core/Icon';
import {Link} from '@astryxdesign/core/Link';
import {Text} from '@astryxdesign/core/Text';
import {Tooltip} from '@astryxdesign/core/Tooltip';
import {VStack} from '@astryxdesign/core/VStack';
import {
  ArrowPathIcon,
  CheckIcon,
  ClipboardDocumentIcon,
  LightBulbIcon,
  ShieldCheckIcon,
} from '@heroicons/react/24/outline';
import {useLayoutEffect, useState, type ComponentType, type ReactNode, type SVGProps} from 'react';
import {DOCS_URL, INSTALL_CMD, INSTALL_OPTIONS, VERSION} from '../site';
import {AstryxRoot, useColorMode} from './AstryxRoot';
import {DashboardDemo, demoSrc} from './DashboardDemo';
import {PulseTerminal} from './PulseTerminal';
import {SiteFooter} from './SiteFooter';
import {SiteHeader} from './SiteHeader';
import {WorkCycle} from './WorkCycle';

type HeroIcon = ComponentType<SVGProps<SVGSVGElement>>;

type SurfaceCard = {title: string; text: string};

type GlanceRow = {label: string; value: ReactNode};

type Faq = {q: string; a: ReactNode};

const HOSTS = [
  ['Claude Code', 'claudecode'],
  ['Cursor', 'cursor'],
  ['GitHub Copilot', 'githubcopilot'],
  ['Codex', 'codex'],
  ['OpenCode', 'opencode'],
  ['VS Code', 'vscode'],
  ['Kiro', 'kiro'],
  ['Antigravity', 'antigravity'],
] as const;

/** Figures quoted in the README and `docs/research.md`. */
const STATS = [
  {
    figure: '+20%',
    claim: 'how much faster experienced developers believed they were with AI.',
    source: 'METR, 2025',
    href: 'https://arxiv.org/abs/2507.09089',
  },
  {
    figure: '−19%',
    claim: 'how much slower they actually measured on real issues.',
    source: 'METR, 2025',
    href: 'https://arxiv.org/abs/2507.09089',
  },
  {
    figure: '74%',
    claim: 'of AI users did not notice they switch windows more than before.',
    source: 'ICSE, 2026',
    href: 'https://doi.org/10.1145/3744916.3787811',
  },
] as const;

const PULSE_PARTS = [
  {label: 'Resume', text: 'The exact next action, written by the last agent.'},
  {label: 'Git', text: 'The current branch, changes you haven’t committed and the latest commit.'},
  {label: 'Needs eyes', text: 'Work an agent finished that nobody has reviewed.'},
  {label: 'In the air', text: 'Questions and concerns that still need an answer.'},
  {label: 'Settled', text: 'Decisions you already made.'},
] as const;

const SURFACE_CARDS: readonly SurfaceCard[] = [
  {
    title: 'Claude Code',
    text: 'With the optional panel installed, type /mental to see your next step and what still needs review.',
  },
  {
    title: 'Cursor',
    text: 'The optional sidebar shows your session. Copy a prompt from the sidebar and paste it into your next chat.',
  },
  {
    title: 'Other coding tools',
    text: 'Your agent can read and write the same notes with Mental commands. It does not need a separate panel.',
  },
];

const LEDGER: {icon: HeroIcon; item: ReactNode; detail: ReactNode; state: string}[] = [
  {
    icon: ShieldCheckIcon,
    item: 'Your notes',
    detail: (
      <>
        Mental saves plain text files in <Code size="inherit">~/.mental/</Code>.
        Removing Mental keeps the files unless you type DELETE.
      </>
    ),
    state: 'Stays here',
  },
  {
    icon: ArrowPathIcon,
    item: 'Version check',
    detail: (
      <>
        Mental sends the package name to npm to check for updates.
        Set <Code size="inherit">MENTAL_SKIP_UPDATE_CHECK=1</Code> to turn this off.
      </>
    ),
    state: 'Optional',
  },
  {
    icon: LightBulbIcon,
    item: 'AI help with decisions',
    detail: (
      <>
        Mental can send text with sensitive details removed to an AI service.
        This starts only after you add a key to <Code size="inherit">~/.mental/config.json</Code>.
      </>
    ),
    state: 'Opt-in',
  },
];

const GLANCE: readonly GlanceRow[] = [
  {
    label: 'You type',
    value: (
      <>
        <Code size="inherit">mental</Code> prints a project summary and exits.
      </>
    ),
  },
  {
    label: 'Agents',
    value: 'Your coding assistants write the journal for you.',
  },
  {
    label: 'Files',
    value: (
      <>
        Plain text in <Code size="inherit">~/.mental</Code>. No account needed for free Mental.
      </>
    ),
  },
  {label: 'Requires', value: 'Node.js 22.13 or newer.'},
  {
    label: 'Tools',
    value: <Link href="#hosts">See supported agents</Link>,
  },
  {
    label: 'Also',
    value: 'Open a dashboard on your computer. Time tracking stays off unless you turn it on.',
  },
  {label: 'License', value: 'MIT.'},
  {label: 'Version', value: `v${VERSION}`},
];

/** Hover text for Mental's own words. Each key is an anchor in the docs glossary (docs/glossary.md). */
const GLOSSARY = {
  hop: 'One stretch of work on a task, from start to the next stopping point.',
  journal: 'A dated Markdown file. Each hop adds one section with what changed and the next step.',
  resume: 'The exact next step, written so the next chat can start on it at once.',
  park: 'Save your place when something interrupts you.',
  handoff: 'A planned stop: write the journal entry, then show where things stand.',
  heartbeat: 'A quick read of where this repo stands: next step, last outcome, git, open items.',
  residue: 'Loose ends that are not finished, such as a concern or a result nobody has checked.',
  pulse: 'One short row per project, so you see all your repos at once.',
  'source-of-truth': 'The Markdown files are the record; Mental can rebuild everything else from them.',
  'fail-open': 'If Mental is missing or breaks, your coding work still continues.',
  'decision-model': 'An optional AI model, with your own key, that improves search and suggestions.',
} as const;

/** A Mental word with its glossary text on hover, focus or tap. The link opens the full entry. */
function Term({id, children}: {id: keyof typeof GLOSSARY; children: ReactNode}) {
  return (
    <Tooltip content={GLOSSARY[id]}>
      <Link href={`${DOCS_URL}/glossary#${id}`}>{children}</Link>
    </Tooltip>
  );
}

const FAQS: readonly Faq[] = [
  {
    q: 'What is Mental?',
    a: (
      <>
        AI coding agents forget where you left off when a chat ends. Mental writes it down, so the
        next chat starts at the next step. Git records what changed. Mental records the{' '}
        <Term id="resume">resume</Term>, the decisions git cannot explain, and the{' '}
        <Term id="residue">residue</Term> that is still in the air.
      </>
    ),
  },
  {
    q: 'Do I have to write the journal myself?',
    a: (
      <>
        No. After you install Mental, your agents write the <Term id="journal">journal</Term>. To
        see where you stand, type <Code size="inherit">mental</Code>. It prints the{' '}
        <Term id="heartbeat">heartbeat</Term>.
      </>
    ),
  },
  {
    q: 'Will it write something after every message?',
    a: (
      <>
        No. Agents write at the end of a <Term id="hop">hop</Term>, when you make a real decision,
        and when a loose end comes up. Session hooks stay off until you run{' '}
        <Code size="inherit">mental hooks on</Code>.
      </>
    ),
  },
  {
    q: 'When do I use park, handoff, or pulse?',
    a: (
      <>
        Use <Term id="park">park</Term> when something interrupts you in the middle of a task. Use{' '}
        <Term id="handoff">handoff</Term> when you stop on purpose. Use{' '}
        <Term id="pulse">pulse</Term> to see all your projects, one row each. For one repo, type{' '}
        <Code size="inherit">mental</Code>. Agents use <Code size="inherit">mental heartbeat --json</Code>.
      </>
    ),
  },
  {
    q: 'Is this chat memory, a vector database, or a hosted brain?',
    a: (
      <>
        No. Plain Markdown files are the <Term id="source-of-truth">source of truth</Term>, and they
        are not a copy of the chat. Free Mental has no cloud store and no account. Mental Pro is an
        optional preview. It syncs only after you run <Code size="inherit">mental login</Code>.
      </>
    ),
  },
  {
    q: 'Does it replace git, issues, or PLAN.md?',
    a: (
      <>
        No. Git still records what changed, and your issues and plans stay where they are.{' '}
        <Code size="inherit">--against PLAN.md</Code> points a journal entry at your plan. Mental
        keeps only the small part that those tools cannot see.
      </>
    ),
  },
  {
    q: 'Where does the data live?',
    a: (
      <>
        In <Code size="inherit">~/.mental</Code> in your home folder. Never commit it. A project
        folder <Code size="inherit">./.mental</Code> exists only after you run{' '}
        <Code size="inherit">mental local</Code>. Uninstall keeps your files unless you type DELETE.
      </>
    ),
  },
  {
    q: 'What leaves my computer?',
    a: (
      <>
        Your journals stay on your computer. A version check can send the package name to npm. Set{' '}
        <Code size="inherit">MENTAL_SKIP_UPDATE_CHECK=1</Code> to turn it off. A{' '}
        <Term id="decision-model">decision model</Term> sends redacted text only after you store a
        key in <Code size="inherit">~/.mental/config.json</Code>. The optional Mental Pro preview
        sends the Mental records of linked projects to{' '}
        <Code size="inherit">app.getmental.dev</Code>, and only after{' '}
        <Code size="inherit">mental login</Code>.
      </>
    ),
  },
  {
    q: 'Does Mental track my hours?',
    a: (
      <>
        Only if you turn it on with <Code size="inherit">mental option track on</Code>. It is off by
        default. With hooks on, it keeps your own time apart from the time the agent works alone. Hours
        never go in git.
      </>
    ),
  },
  {
    q: 'What if Mental is not installed?',
    a: (
      <>
        Mental is built to <Term id="fail-open">fail open</Term>. Your agent finishes the coding
        task, then shows you the install command. Agents never run a .mjs file directly.
      </>
    ),
  },
  {
    q: 'How do I upgrade?',
    a: (
      <>
        Run the install command again, or <Code size="inherit">{INSTALL_CMD}</Code>. The next{' '}
        <Code size="inherit">mental</Code> command refreshes the skill. Your journals stay.
      </>
    ),
  },
  {
    q: 'Which package is it on npm?',
    a: (
      <>
        <Code size="inherit">@balacode/mental</Code>. The package named{' '}
        <Code size="inherit">mental</Code> with no scope is a different project. The command you run
        is <Code size="inherit">mental</Code>.
      </>
    ),
  },
];

function InstallRow({option}: {option: (typeof INSTALL_OPTIONS)[number]}) {
  const [status, setStatus] = useState<'Copy' | 'Copied' | 'Failed'>('Copy');
  async function copy() {
    try {
      await navigator.clipboard.writeText(option.command);
      setStatus('Copied');
      window.setTimeout(() => setStatus('Copy'), 1800);
    } catch {
      setStatus('Failed');
    }
  }
  return (
    <VStack className="install-option" gap={2} width="100%" hAlign="start">
      <Text className="install-step">Install · {option.label}</Text>
      <HStack className="install-row" gap={2} vAlign="center" width="100%">
        <Text className="install-cmd">{option.command}</Text>
        <Button
          label={status === 'Copied' ? status : 'Copy'}
          variant="primary"
          onClick={copy}
          icon={
            <Icon key={status} icon={status === 'Copied' ? CheckIcon : ClipboardDocumentIcon}
              size="sm" color="inherit" />
          }
        />
      </HStack>
      <Text role="status" className={status === 'Failed' ? undefined : 'copy-status'} color="secondary">
        {status === 'Failed' ? 'Copy failed. Select and copy the command manually.' : null}
        {status === 'Copied' ? 'Copied' : null}
      </Text>
    </VStack>
  );
}

function Installer() {
  const [primary, setPrimary] = useState<number | null>(null);
  useLayoutEffect(() => {
    const {userAgentData} = navigator as Navigator & {userAgentData?: {platform?: string}};
    setPrimary(/windows/i.test(userAgentData?.platform || navigator.userAgent) ? 1 : 0);
  }, []);
  const rows = INSTALL_OPTIONS.map((option) => <InstallRow key={option.label} option={option} />);
  return (
    <VStack id="install" gap={0} width="100%">
      {rows[primary ?? 0]}
      {primary === null ? (
        <VStack className="static-options" gap={4}>{rows.slice(1)}</VStack>
      ) : (
        <Collapsible defaultIsOpen={false} trigger="Other install options" className="install-switch">
          <VStack gap={4}>{rows.filter((_, index) => index !== primary)}</VStack>
        </Collapsible>
      )}
    </VStack>
  );
}

function Continuity() {
  return (
    <svg className="thread" viewBox="0 0 600 480" fill="none" aria-hidden="true">
      <defs>
        <pattern id="dots" width="20" height="20" patternUnits="userSpaceOnUse">
          <circle cx="10" cy="10" r="1" fill="currentColor" opacity=".25" />
        </pattern>
      </defs>
      <rect width="600" height="480" fill="url(#dots)" />
      <path d="M10 4v12M4 10h12M590 4v12m-6-6h12M10 464v12m-6-6h12M590 464v12m-6-6h12" stroke="currentColor" />
      <g stroke="currentColor" strokeWidth="1.4">
        {Array.from({length: 36}, (_, i) => (
          <path
            key={i}
            pathLength="1"
            d={`M70 350
              C${205 + i * 6} ${350 + i * 5} ${140 + i * 3} ${85 + i * 3} 330 ${90 + i * 3}
              S${520 + i * 3} ${465 - i * 2} 300 ${385 - i * 3}
              S${235 - i * 5} ${80 + i * 4} 115 ${130 + i * 3}
              S${110 + i * 8} ${570 - i * 3} 530 130`}
          />
        ))}
      </g>
      {[[70, 350, 'park'], [530, 130, 'resume']].map(([x, y, label]) => (
        <g key={label} transform={`translate(${x} ${y})`}>
          <circle r="12" stroke="currentColor" fill="var(--color-background-surface)" />
          <circle r="6" fill="currentColor" />
          <text textAnchor="middle" y={label === 'park' ? 38 : -26} fill="currentColor">{label}</text>
        </g>
      ))}
    </svg>
  );
}

function ViewWindow({src, title}: {src: string; title: string}) {
  const {mode} = useColorMode();
  return (
    <iframe
      key={mode}
      className="view-window"
      src={demoSrc(src, mode)}
      title={title}
      loading="lazy"
    />
  );
}

/** "What to notice" line beside a real artifact. */
function Notice({text}: {text: string}) {
  return (
    <VStack className="notice" gap={1} hAlign="start">
      <Text className="notice-label">What to notice</Text>
      <Text>{text}</Text>
    </VStack>
  );
}

/** Chapter rule: a numbered label over a hairline, then the heading. */
function Chapter({
  id,
  index,
  label,
  title,
  lead,
  children,
}: {
  id: string;
  index: string;
  label: string;
  title: ReactNode;
  lead?: ReactNode;
  children: ReactNode;
}) {
  return (
    <VStack id={id} className="chapter reveal" gap={8} width="100%">
      <HStack className="chapter-rule" gap={4} vAlign="center" width="100%">
        <Text className="chapter-index">{index}</Text>
        <Text className="chapter-label">{label}</Text>
      </HStack>
      <VStack className="chapter-head" gap={3} hAlign="start">
        <Heading level={2} className="chapter-title">
          {title}
        </Heading>
        {lead ? <Text className="chapter-lead">{lead}</Text> : null}
      </VStack>
      {children}
    </VStack>
  );
}

/**
 * Marketing homepage: definition, sample session, and install.
 */
export function Landing() {
  return (
    <AstryxRoot>
      <AppShell
        variant="surface"
        contentPadding={6}
        height="auto"
        topNav={<SiteHeader />}
      >
        <VStack width="100%" hAlign="center">
          <VStack className="page" gap={0} width="100%">
            <VStack id="top" gap={0} width="100%">
              <Grid className="hero" columns={{minWidth: 460, max: 2}} gap={8} align="center" width="100%">
                <VStack className="hero-copy" gap={5} hAlign="start" width="100%">
                  <Text className="eyebrow">Mental CLI / v{VERSION}</Text>
                  <Heading level={1} className="hero-title">
                    Pick up where <em>you left off.</em>
                  </Heading>
                  <VStack gap={3} hAlign="start">
                    <Text className="hero-lead">
                      Start a new chat or switch tools and your AI coding assistant can lose the thread.
                      You end up explaining the project again.
                    </Text>
                    <Text className="hero-how">
                      With Mental, your assistant keeps a short journal in plain files on your computer.
                      Type <Code size="inherit">mental</Code> in your terminal to see decisions, open questions and what to do next.
                    </Text>
                  </VStack>
                  <Installer />
                  <HStack gap={4} vAlign="center" wrap="wrap">
                    <Link href={DOCS_URL} isStandalone>Read the docs</Link>
                    <Text color="secondary">Node.js 22.13 or newer</Text>
                  </HStack>
                </VStack>
                <Continuity />
              </Grid>
              <VStack id="hosts" className="hosts" gap={3} width="100%">
                <Text className="eyebrow">Works with</Text>
                <HStack className="host-list" gap={4} vAlign="center" wrap="wrap" width="100%">
                  {HOSTS.map(([name, slug]) => (
                    <HStack key={slug} gap={2} vAlign="center">
                      <img
                        className={['vscode', 'kiro', 'antigravity'].includes(slug) ? undefined : 'mono'}
                        src={`/logos/${slug}.svg`}
                        alt={name}
                        width={slug === 'codex' ? 92 : 24}
                      />
                      {slug !== 'codex' && <Text aria-hidden="true">{name}</Text>}
                    </HStack>
                  ))}
                </HStack>
              </VStack>
              <WorkCycle />
              <VStack id="demo" className="hero-stage" gap={6} width="100%">
                <Heading level={2} className="chapter-title">Explore a sample session</Heading>
                <DashboardDemo />
              </VStack>
            </VStack>

            <Chapter
              id="pulse"
              index="01"
              label="Terminal"
              title={
                <>
                  Type <Code size="inherit">mental</Code> to catch up
                </>
              }
              lead="One command prints a short project summary and exits. Here’s how to read it."
            >
              <Grid columns={{minWidth: 300, max: 2}} gap={10} align="center" width="100%">
                <VStack gap={6} width="100%">
                  <VStack className="pulse-parts" gap={0} width="100%">
                    {PULSE_PARTS.map((part) => (
                      <HStack
                        key={part.label}
                        className="pulse-part"
                        gap={4}
                        vAlign="start"
                        width="100%"
                      >
                        <Text className="pulse-part-label">{part.label}</Text>
                        <Text className="pulse-part-text">{part.text}</Text>
                      </HStack>
                    ))}
                  </VStack>
                  <Notice text="The first line tells you what to do next. You don’t have to search through old chats." />
                </VStack>
                <VStack className="glow-frame" width="100%">
                  <PulseTerminal />
                </VStack>
              </Grid>
            </Chapter>

            <Chapter
              id="session"
              index="02"
              label="One session"
              title="What’s open? What’s decided?"
              lead="These two views show the same project. One lists work to check. The other explains past choices."
            >
              <Grid columns={{minWidth: 320, max: 2}} gap={6} width="100%">
                <VStack className="view-card" gap={4} hAlign="start">
                  <ViewWindow
                    src="/demo/index.html?embed=1#/attention"
                    title="Attention view from the sample session"
                  />
                  <VStack gap={1} hAlign="start">
                    <Text className="view-card-title">Attention</Text>
                    <Text className="view-card-text">What still needs your attention.</Text>
                  </VStack>
                </VStack>
                <VStack className="view-card" gap={4} hAlign="start">
                  <ViewWindow
                    src="/demo/index.html?embed=1#/decisions"
                    title="Decisions view from the sample session"
                  />
                  <VStack gap={1} hAlign="start">
                    <Text className="view-card-title">Decisions</Text>
                    <Text className="view-card-text">What you chose and why.</Text>
                  </VStack>
                </VStack>
              </Grid>
            </Chapter>

            <Chapter
              id="surfaces"
              index="03"
              label="In the tools"
              title="Inside the tools you already use"
              lead="Mental gives your coding assistant instructions for keeping notes. You can also see those notes inside Claude Code and Cursor."
            >
              <Grid columns={{minWidth: 220, max: 3}} gap={4} width="100%">
                {SURFACE_CARDS.map((card) => (
                  <VStack key={card.title} className="bento" gap={3} hAlign="start">
                    <Heading level={3} className="bento-title">
                      {card.title}
                    </Heading>
                    <Text className="bento-text">{card.text}</Text>
                  </VStack>
                ))}
              </Grid>
              <Link href="/docs/agents" isStandalone>
                How to set up the panels
              </Link>
            </Chapter>

            <Chapter
              id="privacy"
              index="04"
              label="Privacy"
              title="What leaves your computer?"
              lead="Your journal stays on your computer by default. Free Mental needs no account."
            >
              <VStack className="ledger" gap={0} width="100%">
                {LEDGER.map((row) => (
                  <HStack key={row.state} className="ledger-row" gap={5} vAlign="center" width="100%">
                    <HStack className="ledger-icon" vAlign="center" hAlign="center">
                      <Icon icon={row.icon} size="sm" color="accent" />
                    </HStack>
                    <VStack className="ledger-body" gap={1} hAlign="start">
                      <Text className="ledger-item">{row.item}</Text>
                      <Text className="ledger-detail">{row.detail}</Text>
                    </VStack>
                    <Text className="ledger-state">{row.state}</Text>
                  </HStack>
                ))}
              </VStack>
              <Link href="/docs/identity" isStandalone>
                Privacy in the docs
              </Link>
            </Chapter>

            <Chapter id="glance" index="05" label="At a glance" title="At a glance">
              <VStack className="glance" gap={0} width="100%">
                {GLANCE.map((row) => (
                  <HStack key={row.label} className="glance-row" gap={5} vAlign="start" width="100%">
                    <Text className="glance-label">{row.label}</Text>
                    <Text className="glance-value">{row.value}</Text>
                  </HStack>
                ))}
              </VStack>
            </Chapter>

            <Chapter
              id="why"
              index="06"
              label="The measurement"
              title="What gets lost when you switch tasks?"
              lead="It’s hard to notice how often you switch windows or how long work takes. These studies looked at AI coding tools. They did not test Mental."
            >
              <Grid columns={{minWidth: 240, max: 3}} gap={4} width="100%">
                {STATS.map((stat) => (
                  <VStack key={stat.figure} className="stat" gap={4} hAlign="start">
                    <Text className="stat-figure">{stat.figure}</Text>
                    <Text className="stat-claim">{stat.claim}</Text>
                    <Link href={stat.href} isExternalLink isStandalone>
                      {stat.source}
                    </Link>
                  </VStack>
                ))}
              </Grid>
            </Chapter>

            <Chapter id="faq" index="07" label="FAQ" title="Short answers">
              <VStack className="faq" width="100%">
                <CollapsibleGroup type="multiple" hasDividers>
                  {FAQS.map((item) => (
                    <Collapsible key={item.q} value={item.q} trigger={item.q}>
                      <Text color="secondary">{item.a}</Text>
                    </Collapsible>
                  ))}
                </CollapsibleGroup>
              </VStack>
            </Chapter>

            <VStack className="finale reveal" gap={6} hAlign="start" width="100%">
              <Text className="finale-word" aria-hidden="true">
                mental
              </Text>
              <Text className="finale-lead">Start your next chat without explaining it all again.</Text>
              <HStack gap={4} hAlign="start" wrap="wrap">
                <Button label="Install Mental" variant="primary" size="lg" href="#install" />
                <Button label="Read the docs" variant="ghost" size="lg" href={DOCS_URL} />
              </HStack>
            </VStack>

            <SiteFooter />
          </VStack>
        </VStack>
      </AppShell>
    </AstryxRoot>
  );
}

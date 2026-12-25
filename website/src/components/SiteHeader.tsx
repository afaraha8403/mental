import {Button} from '@astryxdesign/core/Button';
import {Icon} from '@astryxdesign/core/Icon';
import {IconButton} from '@astryxdesign/core/IconButton';
import {TopNav, TopNavHeading, TopNavItem} from '@astryxdesign/core/TopNav';
import {MoonIcon, SunIcon} from '@heroicons/react/24/outline';
import {useEffect, useState} from 'react';
import {APP_URL, GITHUB_URL} from '../site';
import {useColorMode} from './AstryxRoot';

const NAV = [
  {label: 'How it works', href: '#workflow'},
  {label: 'Demo', href: '#demo'},
  {label: 'Terminal', href: '#pulse'},
  {label: 'Privacy', href: '#privacy'},
  {label: 'FAQ', href: '#faq'},
  {label: 'Docs', href: '/docs'},
];

/** Shared navigation with links back to homepage sections. */
export function SiteHeader({atHome = true}: {atHome?: boolean}) {
  const {mode, toggleMode} = useColorMode();
  const [active, setActive] = useState('');
  useEffect(() => {
    if (!atHome) {
      if (location.pathname.startsWith('/docs')) setActive('/docs');
      return;
    }
    const sections = NAV.filter(({href}) => href.startsWith('#')).map(({href}) =>
      document.querySelector(href),
    );
    function update() {
      const line = Math.max(100, window.innerHeight * 0.3);
      const current = sections.find((section) => {
        const rect = section?.getBoundingClientRect();
        return rect && rect.top <= line && rect.bottom > line;
      });
      setActive(current ? `#${current.id}` : '');
    }
    update();
    window.addEventListener('scroll', update, {passive: true});
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [atHome]);
  const themeIcon = mode === 'dark' ? SunIcon : MoonIcon;
  const themeLabel =
    mode === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';

  return (
    <TopNav
      label="Mental CLI"
      heading={
        <TopNavHeading
          heading="Mental CLI"
          logo={<img src={mode === 'dark' ? '/logo-dark.svg' : '/logo.svg'} alt="" width={36} height={36} />}
          headingHref="/"
        />
      }
      centerContent={
        <>
          {NAV.map((item) => (
            <TopNavItem
              key={item.href}
              label={item.label}
              isSelected={active === item.href}
              href={
                atHome || item.href.startsWith('/') ? item.href : `/${item.href}`
              }
            />
          ))}
        </>
      }
      endContent={
        <>
          <IconButton
            label={themeLabel}
            tooltip={themeLabel}
            variant="ghost"
            icon={<Icon icon={themeIcon} size="sm" color="inherit" />}
            onClick={toggleMode}
          />
          <IconButton
            label="GitHub"
            tooltip="GitHub"
            variant="ghost"
            href={GITHUB_URL}
            target="_blank"
            rel="noopener noreferrer"
            icon={<img className="mono" src="/logos/github.svg" alt="GitHub" width={20} height={20} />}
          />
          <Button label="Sign in" variant="ghost" href={APP_URL} />
          <Button label="Install" variant="primary" href={atHome ? '#install' : '/#install'} />
        </>
      }
    />
  );
}

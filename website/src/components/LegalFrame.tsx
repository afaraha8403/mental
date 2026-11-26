import {AppShell} from '@astryxdesign/core/AppShell';
import {VStack} from '@astryxdesign/core/VStack';
import type {ReactNode} from 'react';
import {AstryxRoot} from './AstryxRoot';
import {SiteFooter} from './SiteFooter';
import {SiteHeader} from './SiteHeader';

/** Shell for a draft legal page: site header, one prose column, site footer. */
export function LegalFrame({children}: {children?: ReactNode}) {
  return (
    <AstryxRoot>
      <AppShell
        variant="surface"
        contentPadding={6}
        height="auto"
        topNav={<SiteHeader atHome={false} />}
      >
        <VStack width="100%" hAlign="center">
          <VStack className="docs-body" gap={10} width="100%" paddingBlock={10}>
            {children}
            <SiteFooter />
          </VStack>
        </VStack>
      </AppShell>
    </AstryxRoot>
  );
}

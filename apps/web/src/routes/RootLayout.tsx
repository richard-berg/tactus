import type { ReactNode } from 'react';
import { Outlet } from '@tanstack/react-router';
import { defineMessages, FormattedMessage } from 'react-intl';

const messages = defineMessages({
  skip: {
    id: 'layout.skip-to-content',
    defaultMessage: 'Skip to main content',
    description: 'First link on every page, for keyboard users.',
  },
});

export function SkipLink() {
  return (
    <a
      href="#main"
      className="sr-only focus:not-sr-only focus:absolute focus:start-2 focus:top-2 focus:z-50 focus:inline-block focus:rounded-md focus:bg-surface focus:px-4 focus:py-3"
    >
      <FormattedMessage {...messages.skip} />
    </a>
  );
}
export function Standalone({ children }: { children?: ReactNode }) {
  return (
    <>
      <SkipLink />
      <main
        id="main"
        tabIndex={-1}
        className="mx-auto max-w-2xl p-4 wrap-anywhere"
      >
        {children ?? <Outlet />}
      </main>
    </>
  );
}

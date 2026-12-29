import { useMatches } from '@tanstack/react-router';
import { useLayoutEffect, useRef } from 'react';
import { useIntl, type MessageDescriptor } from 'react-intl';
import { messages } from './messages.ts';

declare module '@tanstack/react-router' {
  interface StaticDataRouteOption {
    title?: MessageDescriptor;
  }
}

const globalTitle: MessageDescriptor = messages.globalTitle;
const orgTitle: MessageDescriptor = messages.title;
export function PageHeading({
  org,
  title,
  displayName,
}: {
  org?: string;
  title?: MessageDescriptor;
  displayName?: string;
}) {
  const intl = useIntl();
  const heading = useRef<HTMLHeadingElement>(null);
  const match = useMatches({ select: (matches) => matches.at(-1) });
  const page = title ?? match?.staticData.title;
  if (!page) throw new Error('Missing page title');
  const name = displayName ?? intl.formatMessage(page);
  const tabTitle =
    org === undefined
      ? intl.formatMessage(globalTitle, { page: name })
      : intl.formatMessage(orgTitle, { page: name, org });
  useLayoutEffect(() => {
    document.title = tabTitle;
    heading.current?.focus();
    return () => {
      document.title = 'Tactus';
    };
  }, [match?.id, tabTitle]);
  return (
    <h1
      ref={heading}
      tabIndex={-1}
      className="w-fit text-2xl font-bold tracking-tight wrap-anywhere focus:outline-none"
    >
      {displayName !== undefined ? (
        <bdi data-i18n-exempt>{displayName}</bdi>
      ) : page.id === messages.overview.id && org !== undefined ? (
        <bdi data-i18n-exempt>{org}</bdi>
      ) : (
        name
      )}
    </h1>
  );
}

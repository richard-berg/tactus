import { Link } from '@tanstack/react-router';
import { FormattedMessage } from 'react-intl';
import type { OrgSummary } from '../org/index.ts';
import { messages } from './messages.ts';

export function Brand() {
  return (
    <Link
      to="/"
      className="inline-flex min-h-(--tactus-min-target) items-center gap-2 text-lg font-bold tracking-tight"
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 32 32"
        className="size-8 shrink-0 text-accent"
        fill="none"
      >
        <rect width="32" height="32" rx="9" fill="currentColor" />
        <path
          className="text-on-accent"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          d="M7 15v4m6-10v14m6-17v14m6-9v4"
        />
      </svg>
      <FormattedMessage {...messages.product} />
    </Link>
  );
}

export function OrgLabel({ org }: { org: OrgSummary }) {
  return (
    <>
      <bdi className="font-medium" data-i18n-exempt>
        {org.name}
      </bdi>
      <span className="rounded-md border border-current/25 px-2 py-0.5 text-sm">
        <FormattedMessage {...messages[org.status]} />
      </span>
    </>
  );
}

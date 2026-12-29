import { Link, useParams } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { FormattedMessage, useIntl } from 'react-intl';
import { Button } from '../components/ui/button.tsx';
import { reports } from '../reports/messages.ts';
import { useOrg, useOrgCapabilities, useOrgMembership } from '../org/index.ts';
import { messages } from './messages.ts';
import { navItems, visibleNavItems, type NavItem } from './nav.ts';

export function Navigation() {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const org = useOrg();
  const { capturedMailId } = useParams({ strict: false });
  const intl = useIntl();
  const capabilities = useOrgCapabilities();
  const items = visibleNavItems(
    navItems,
    (capability) => capabilities.has(capability),
    useOrgMembership().productionAttendance,
  );

  const reportItems = items.filter((item) => item.group === 'reports');
  const admin = items.filter((item) => item.group === 'admin');
  function close() {
    if (!open) return;
    setOpen(false);
    button.current?.focus();
  }

  function link(item: NavItem) {
    // A message has no destination until the admin selects one.
    if (item.id === 'captured-message' && !capturedMailId) return null;
    return (
      <Link
        key={item.id}
        to={item.to}
        params={{
          orgSlug: org.slug,
          ...(capturedMailId && { capturedMailId }),
        }}
        activeOptions={{ exact: !item.descendants, includeSearch: false }}
        onClick={close}
        className="flex min-h-(--tactus-min-target) items-center rounded-md px-4 py-2 text-sm font-medium hover:bg-surface aria-[current=page]:bg-accent/10 aria-[current=page]:text-accent"
      >
        <FormattedMessage {...item.label} />
      </Link>
    );
  }

  return (
    <nav
      aria-label={intl.formatMessage(messages.main)}
      className="border-b border-line/25 px-4 py-4 lg:border-e lg:border-b-0 lg:p-6"
      onKeyDown={(event) => {
        if (event.key === 'Escape') close();
      }}
    >
      <Button
        ref={button}
        variant="outline"
        size="sm"
        className="lg:hidden"
        aria-expanded={open}
        aria-controls="main-links"
        onClick={() => {
          setOpen(!open);
        }}
      >
        <svg aria-hidden="true" viewBox="0 0 20 20" className="size-5">
          <path
            d="M2 5h16M2 10h16M2 15h16"
            stroke="currentColor"
            strokeWidth="1.75"
          />
        </svg>
        <FormattedMessage {...messages.menu} />
      </Button>
      <div
        id="main-links"
        className={open ? 'mt-3 lg:mt-0' : 'hidden lg:block'}
      >
        {items.filter((item) => item.group === 'main').map(link)}
        {reportItems.length > 0 && (
          <>
            <h2 className="mt-6 mb-2 px-4 text-sm font-semibold text-muted">
              <FormattedMessage {...reports.title} />
            </h2>
            {reportItems.map(link)}
          </>
        )}
        <Administration items={admin}>{admin.map(link)}</Administration>
      </div>
    </nav>
  );
}

export function Administration({
  items,
  children,
}: {
  items: NavItem[];
  children: React.ReactNode;
}) {
  return (
    items.length > 0 && (
      <>
        <h2 className="mt-6 mb-2 px-4 text-sm font-semibold text-muted">
          <FormattedMessage {...messages.admin} />
        </h2>
        {children}
      </>
    )
  );
}

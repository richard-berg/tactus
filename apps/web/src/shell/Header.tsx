import { Link } from '@tanstack/react-router';
import { FormattedMessage } from 'react-intl';
import { useSignOut } from '../auth/SignOut.tsx';
import { messages as auth } from '../auth/messages.ts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '../components/ui/dropdown-menu.tsx';
import { useOrg, useOrgMembership, type OrgSummary } from '../org/index.ts';
import { Brand, OrgLabel } from './Brand.tsx';

function Chevron() {
  return (
    <svg
      className="size-4 shrink-0 text-muted"
      viewBox="0 0 16 16"
      aria-hidden="true"
    >
      <path
        d="m3 6 5 5 5-5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
      />
    </svg>
  );
}

function OrgSwitcher({ orgs }: { orgs: readonly OrgSummary[] }) {
  const current = useOrg();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="flex min-h-(--tactus-min-target) w-full max-sm:order-last sm:w-auto sm:max-w-xl cursor-pointer flex-wrap [&>svg]:ms-auto items-center gap-2 rounded-md border border-line/40 px-3 py-2 text-start hover:bg-surface data-[state=open]:bg-surface">
        <OrgLabel org={current} />
        <Chevron />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="min-w-(--radix-dropdown-menu-trigger-width)"
      >
        {orgs.map((org) => (
          <DropdownMenuItem
            asChild
            key={org.id}
            textValue={org.name}
            className="flex-wrap"
          >
            <Link to="/o/$orgSlug" params={{ orgSlug: org.slug }}>
              <OrgLabel org={org} />
              {org.id === current.id && (
                <svg
                  className="ms-auto size-5"
                  aria-hidden="true"
                  viewBox="0 0 20 20"
                >
                  <path
                    d="m3 10 5 5 9-10"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                  />
                </svg>
              )}
            </Link>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function AccountMenu({ email }: { email: string }) {
  const { displayName } = useOrgMembership();
  const { busy, failed, signOut } = useSignOut();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="ms-auto flex min-h-(--tactus-min-target) max-w-full sm:max-w-xs cursor-pointer items-center gap-2 rounded-md px-2 text-start font-medium hover:bg-surface data-[state=open]:bg-surface">
        <svg
          aria-hidden="true"
          className="size-6 shrink-0 text-muted"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
        >
          <circle cx="12" cy="12" r="10" />
          <circle cx="12" cy="9" r="3" />
          <path d="M5 19q7-9 14 0" />
        </svg>
        <bdi className="line-clamp-2" data-i18n-exempt>
          {displayName}
        </bdi>
        <Chevron />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel className="mb-1 border-b border-line/25 px-3 py-2 text-muted">
          <bdi data-i18n-exempt>{email}</bdi>
        </DropdownMenuLabel>
        <DropdownMenuItem asChild>
          <Link to="/account/passkeys">
            <FormattedMessage {...auth.passkeys} />
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={busy}
          onSelect={(event) => {
            event.preventDefault();
            void signOut();
          }}
        >
          <FormattedMessage {...auth.signout} />
        </DropdownMenuItem>
      </DropdownMenuContent>
      {failed && (
        <p role="alert">
          <FormattedMessage {...auth.offline} />
        </p>
      )}
    </DropdownMenu>
  );
}

export function Header({
  orgs,
  email,
}: {
  orgs: readonly OrgSummary[];
  email: string;
}) {
  return (
    <header className="flex flex-wrap items-center gap-x-2 gap-y-2 sm:gap-x-6 border-b border-line/25 px-4 py-3 text-sm lg:px-8">
      <Brand />
      <OrgSwitcher orgs={orgs} />
      <AccountMenu email={email} />
    </header>
  );
}

import { CancelledError } from '@tanstack/react-query';
import { OrgSlug } from '@tactus/domain/org-slug';
import { allows, type Requirement } from './access.ts';
import { notFound, redirect } from '@tanstack/react-router';
import { sessionQuery, type RouterContext } from '../auth/session.ts';
import { StaleTimeTravelResponse } from '../time-travel/middleware.ts';
import { membershipQuery, orgsQuery, type OrgMembership } from './queries.ts';
import { lastOrgSlug } from './storage.ts';

export async function chooseOrg({ context }: { context: RouterContext }) {
  const orgs = await context.queryClient.query(orgsQuery(context.api));
  if (!orgs.length) return;
  const last = OrgSlug.safeParse(lastOrgSlug());
  const org =
    orgs.length === 1
      ? orgs[0]
      : orgs.find((item) => last.success && item.slug === last.data);
  return org
    ? redirect({
        to: '/o/$orgSlug',
        params: { orgSlug: org.slug },
        replace: true,
      })
    : redirect({ to: '/orgs', replace: true });
}

function found(value: unknown): asserts value {
  if (!value) notFound({ throw: true });
}

export async function requireOrg({
  context,
  params,
}: {
  context: RouterContext;
  params: { orgSlug: string };
}) {
  const slug = OrgSlug.safeParse(params.orgSlug);
  found(slug.success);
  const orgs = await context.queryClient.query(orgsQuery(context.api));
  const org = orgs.find((item) => item.slug === slug.data);
  found(org);
  const options = membershipQuery(context.api, org.id);
  const selection = context.timeTravel.snapshot(org.id);
  const sessionKey = sessionQuery(context.api).queryKey;
  const viewer = context.queryClient.getQueryData(sessionKey);
  const membership = await context.queryClient
    .query(options)
    .catch((error: unknown) => {
      // A selection may change during navigation (including a rejected
      // stored instant). Retry once only if the same viewer is still active.
      if (
        (error instanceof CancelledError ||
          error instanceof StaleTimeTravelResponse) &&
        viewer &&
        context.queryClient.getQueryData(sessionKey) === viewer &&
        selection.version !== context.timeTravel.snapshot(org.id).version
      )
        return context.queryClient.query(options);
      throw error;
    });
  found(membership);
  return { membership };
}

export function requireCapability(capability: Requirement) {
  return ({ context }: { context: { membership: OrgMembership } }) => {
    const { capabilities, productionAttendance } = context.membership;
    if (
      !allows(capability, (c) => capabilities.includes(c), productionAttendance)
    )
      notFound({ throw: true, data: 'forbidden' });
    return { requiredCapability: capability };
  };
}

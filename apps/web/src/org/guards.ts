import { OrgSlug } from '@tactus/domain/org-slug';
import type { Capability } from '@tactus/domain';
import { notFound, redirect } from '@tanstack/react-router';
import type { RouterContext } from '../auth/session.ts';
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
  const membership = await context.queryClient.query(
    membershipQuery(context.api, org.id),
  );
  found(membership);
  return { membership };
}

export function requireCapability(capability: Capability) {
  return ({ context }: { context: { membership: OrgMembership } }) => {
    if (!context.membership.capabilities.includes(capability))
      notFound({ throw: true, data: 'forbidden' });
    return { requiredCapability: capability };
  };
}

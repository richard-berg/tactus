import type { Capability } from '@tactus/domain';
import { createContext, useContext } from 'react';
import type { OrgMembership, OrgSummary } from './queries.ts';

export { orgQueryKey, type OrgSummary } from './queries.ts';
export { requireCapability } from './guards.ts';

export const OrgContext = createContext<{
  membership: OrgMembership;
  capabilities: ReadonlySet<Capability>;
} | null>(null);

function useOrgContext() {
  const context = useContext(OrgContext);
  if (!context) throw new Error('Outside organization layout');
  return context;
}

export function useOrg(): OrgSummary {
  return useOrgContext().membership.org;
}

export function useOrgMembership() {
  const { orgPersonId, displayName, productionAttendance } =
    useOrgContext().membership;
  return { orgPersonId, displayName, productionAttendance };
}

export function useOrgCapabilities() {
  return useOrgContext().capabilities;
}

export function useCan(capability: Capability) {
  return useOrgCapabilities().has(capability);
}

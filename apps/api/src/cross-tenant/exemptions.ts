// Changes require operator review. Every other operation must use createOrgRoute().
export const CROSS_TENANT_EXEMPT: Readonly<Record<string, string>> = {
  getHealth: 'Liveness only, no tenant data',
  requestEmailCode: 'Starts a platform login before an org is selected',
  verifyEmailCode: 'Verifies a platform login before an org is selected',
  getSession: 'Returns the current platform session',
  signOut: 'Ends the current platform session',
  listMyOrgs: 'Discovers accessible orgs before selecting one',
};

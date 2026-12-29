// Changes require operator review. Every other operation must use createOrgRoute().
export const CROSS_TENANT_EXEMPT: Readonly<Record<string, string>> = {
  getHealth: 'Liveness only, no tenant data',
  requestEmailCode: 'Starts a platform login before an org is selected',
  verifyEmailCode: 'Verifies a platform login before an org is selected',
  startPasskeyRegistration:
    'Issues a challenge for the signed-in platform account',
  finishPasskeyRegistration:
    'Registers a passkey for the account that started registration',
  listPasskeys: 'Lists only the signed-in account’s passkeys',
  deletePasskey: 'Removes only a passkey owned by the signed-in account',
  startPasskeySignIn:
    'Issues a usernameless challenge before an org is selected',
  finishPasskeySignIn:
    'Creates a platform session for the verified credential’s owner',
  getSession: 'Returns the current platform session',
  signOut: 'Ends the current platform session',
  listMyOrgs: 'Discovers accessible orgs before selecting one',
};

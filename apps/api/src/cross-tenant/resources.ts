// Global parameter names. The production test type-checks these tables against the seed.
export const PARAM_RESOURCES = {
  orgPersonId: 'orgPerson',
  mailAllowlistEntryId: 'mailAllowlistEntry',
  capturedMailId: 'capturedMail',
  originId: 'capturedMail',
  sourceId: 'importSource',
  runId: 'importRun',
} as const;

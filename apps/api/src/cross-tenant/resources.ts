// Global parameter names. The production test type-checks these tables against the seed.
export const PARAM_RESOURCES = {
  seasonId: 'season',
  productionId: 'production',
  eventId: 'event',
  orgPersonId: 'orgPerson',
  eventId: 'event',
  ensembleId: 'ensemble',
  ruleId: 'reminderRule',
  scheduleId: 'reportSchedule',
  templateId: 'messageTemplate',
  mailAllowlistEntryId: 'mailAllowlistEntry',
  capturedMailId: 'capturedMail',
  originId: 'capturedMail',
} as const;

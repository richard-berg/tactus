// The production schema. Drizzle Kit generates migrations from every table exported here, and
// schema.test.ts checks each one against the conventions in ../conventions.ts. Declare tables with
// tenantTable() or globalTable(), and give every column a data class.
export {
  attendancePolicyVersion,
  attendancePolicyAdoption,
  escalationLadder,
  escalationStep,
} from './attendance-policy.ts';
export { attendance, attendanceValueDef, leave, rsvp } from './attendance.ts';
export { audition, auditionStageDef } from './auditions.ts';
export { audienceMember, audienceRefresh } from './audience.ts';
export { auditLog, globalAuditLog } from './audit.ts';
export {
  authAccount,
  authPasskey,
  authSession,
  authVerification,
  rateLimitBucket,
} from './auth.ts';
export { customFieldDef } from './custom-fields.ts';
export { domainEvent } from './domain-event.ts';
export { capturedMail, mailAllowlistEntry } from './evaluation.ts';
export {
  messageTemplate,
  notification,
  notificationDelivery,
  reminderRule,
  reminderRun,
  reminderSkip,
  reportSchedule,
  reportRun,
} from './notifications.ts';
export {
  org,
  orgPerson,
  orgSettings,
  person,
  personOrgLink,
  platformOperator,
  policyBinding,
} from './people.ts';
export {
  productionSectionOverride,
  rosterEntry,
  rosterEventOverride,
  rosterStateDef,
} from './rosters.ts';
export { event, eventType, production } from './schedule.ts';
export { ensemble, season, section, sectionAssignment } from './structure.ts';
export {
  groupMembership,
  personGroup,
  position,
  positionHolder,
  roleAssignment,
} from './taxonomy.ts';

export {
  importProfile,
  importSource,
  importRun,
  importDecision,
  importReviewItem,
  importReviewCluster,
  externalRef,
} from './import.ts';
export { pipelineSection } from './reports.ts';

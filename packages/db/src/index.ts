export { AUDIT_TABLES, checkAuditCoverage } from './audit.ts';
export { bootstrapDatabase } from './bootstrap.ts';
export { checkCommandLayer, COMMAND_LAYER_CHECKS } from './command-layer.ts';
export type { CommandLayerCheck } from './command-layer.ts';
export { bootstrapRoles, checkRolePosture, ROLES } from './roles.ts';
export type { RoleKey } from './roles.ts';
export { checkRlsCoverage } from './rls.ts';
export {
  ACTOR_KINDS,
  isSystemPurpose,
  MAX_SYSTEM_PURPOSE_LENGTH,
  SESSION_SETTINGS,
  setSessionContext,
  SYSTEM_PURPOSE_PATTERN,
} from './session.ts';
export type {
  Actor,
  ActorKind,
  SessionContext,
  SystemActor,
  SystemPurpose,
} from './session.ts';

export * from './conventions.ts';
export * from './facts.ts';
export { migrate, MIGRATIONS_FOLDER, WORKER_SCHEMA } from './migrate.ts';
export * from './people.ts';
export * from './queries/attendance-policy.ts';
export * from './queries/evaluate-attendance-policy.ts';
export * from './queries/attendance.ts';
export * from './queries/auditions.ts';
export { importRunRequiresWipe } from './queries/import.ts';
export * from './queries/leave.ts';
export * from './queries/rosters.ts';
export * from './queries/schedule.ts';
export * from './queries/structure.ts';
export * as schema from './schema/index.ts';
export * from './temporal.ts';
export { uuidv7 } from './uuid.ts';

export { authStore, existingLoginEmails } from './auth-adapter.ts';
export * from './purge.ts';

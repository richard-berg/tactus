export { applyTimeDefaults } from './defaults.ts';
export { compileAudience, resolvedShape } from './compile.ts';
export type { CompiledAudience, OperandScope } from './compile.ts';
export {
  evaluateAudience,
  explainAudience,
  isAudienceMember,
  isInExpressionGroup,
  loadAudienceCatalog,
} from './evaluate.ts';
export type {
  AudienceCatalogReader,
  AudienceExplanation,
  AudienceExecutor,
  EvaluationContext,
} from './evaluate.ts';
export {
  assertAcyclicGroups,
  GroupCycleError,
  groupMembers,
  lockAudiences,
  refreshGroup,
  refreshOrgAudiences,
} from './materialize.ts';
export type {
  AudienceTx,
  AudienceWriteContext,
  GroupRefresh,
} from './materialize.ts';
export { resolveProdRef, resolveSeasonRef } from './references.ts';
export { resolveAudience } from './resolve.ts';
export * from './types.ts';
export { validateAudience } from './validate.ts';

// Import contracts (ADR-024, domain model §10).
// The database mirrors the value lists in literal CHECK constraints.
import { z } from 'zod';

export const CONNECTOR_KINDS = ['choirgenius', 'monday'] as const;
export type ConnectorKind = (typeof CONNECTOR_KINDS)[number];

export const PROFILE_PRESETS = ['generic', 'cantori'] as const;
export type ProfilePreset = (typeof PROFILE_PRESETS)[number];

export const CONNECTION_STATUSES = [
  'untested',
  'ok',
  'auth_failed',
  'unreachable',
  'error',
] as const;
export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number];

export const IMPORT_RUN_STATUSES = [
  'queued',
  'fetching',
  'mapping',
  'awaiting_review',
  'committing',
  'committed',
  'failed',
  'cancelled',
] as const;
export type ImportRunStatus = (typeof IMPORT_RUN_STATUSES)[number];

export const ACTIVE_RUN_STATUSES = [
  'queued',
  'fetching',
  'mapping',
  'awaiting_review',
  'committing',
] as const satisfies readonly ImportRunStatus[];
export type ActiveRunStatus = (typeof ACTIVE_RUN_STATUSES)[number];

export const IMPORT_RUN_MODES = ['initial', 'replay'] as const;
export type ImportRunMode = (typeof IMPORT_RUN_MODES)[number];

export const REVIEW_ITEM_STATUSES = [
  'pending',
  'decided',
  'defaulted',
] as const;
export type ReviewItemStatus = (typeof REVIEW_ITEM_STATUSES)[number];

export const IMPORT_ERROR_CODES = [
  'auth_failed',
  'unreachable',
  'blocked_address',
  'rate_limited',
  'timeout',
  'too_large',
  'unexpected_response',
  'credentials_missing',
  'connector_disabled',
  'cancelled',
  'commit_conflict',
  'internal',
] as const;
export type ImportErrorCode = (typeof IMPORT_ERROR_CODES)[number];

const id = z.uuid({ error: 'Invalid ID' });

const count = z
  .int({ error: 'Invalid count' })
  .nonnegative({ error: 'Invalid count' });

/**
 * JSON storage contract for connector configuration and review payloads.
 * Connector and review-kind schemas validate their specific shapes.
 */
export const ImportJson = z.json();
export type ImportJson = z.infer<typeof ImportJson>;

/** Directory data only. Credentials belong in the SecretStore. */
export type ImportSourceConfig = Record<string, ImportJson>;

/** Directory data only. Validated against the registered kind's value schema. */
export type ImportDecisionValue = ImportJson;

/** Personal data at most. Validated against the registered proposal schema. */
export type ImportReviewProposal = ImportJson;

export const ExternalKey = z.strictObject({
  sourceId: id,
  type: z.string({ error: 'Invalid external type' }),
  // PostgreSQL length(text) counts characters, including supplementary
  // Unicode characters as one character each.
  id: z
    .string({ error: 'Invalid external ID' })
    .refine((value) => Array.from(value).length <= 512, {
      error: 'Invalid external ID',
    }),
});
export type ExternalKey = z.infer<typeof ExternalKey>;

/**
 * Persisted progress uses the run status vocabulary for its phase.
 * Optional properties are omitted when absent.
 */
export const ImportRunProgress = z
  .strictObject({
    phase: z.enum(IMPORT_RUN_STATUSES, { error: 'Invalid import phase' }),
    sourceId: id.optional(),
    done: count,
    total: count.optional(),
  })
  .transform(
    ({
      phase,
      sourceId,
      done,
      total,
    }): {
      phase: ImportRunStatus;
      sourceId?: string;
      done: number;
      total?: number;
    } => ({
      phase,
      ...(sourceId === undefined ? {} : { sourceId }),
      done,
      ...(total === undefined ? {} : { total }),
    }),
  );
export type ImportRunProgress = z.infer<typeof ImportRunProgress>;

export const ImportEntityCounts = z.strictObject({
  created: count,
  updated: count,
  unchanged: count,
});
export type ImportEntityCounts = z.infer<typeof ImportEntityCounts>;

export const ImportReviewCounts = z.strictObject({
  pending: count,
  decided: count,
  defaulted: count,
});
export type ImportReviewCounts = z.infer<typeof ImportReviewCounts>;

/** Entity table names and registered review kinds are the respective keys. */
export const ImportRunCounts = z.strictObject({
  entities: z.record(z.string(), ImportEntityCounts),
  reviews: z.record(z.string(), ImportReviewCounts),
});
export type ImportRunCounts = z.infer<typeof ImportRunCounts>;

export const ImportFingerprint = z
  .string({ error: 'Invalid fingerprint' })
  .regex(/^[0-9a-f]{64}$/, { error: 'Invalid fingerprint' });
export type ImportFingerprint = z.infer<typeof ImportFingerprint>;

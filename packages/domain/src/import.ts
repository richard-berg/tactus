// Import contracts (ADR-024, domain model §10).
// The database mirrors the value lists in literal CHECK constraints.
import { z } from 'zod';
import { IMPORT_RUN_STATUSES, type ImportRunStatus } from './import-wizard.ts';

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

export {
  ACTIVE_RUN_STATUSES,
  IMPORT_RUN_STATUSES,
  canTransitionImportRun,
  type ActiveRunStatus,
  type ImportRunStatus,
} from './import-wizard.ts';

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
 * Raw JSON contract for connector configuration and review payloads.
 * Connector and review-kind schemas validate their specific shapes.
 */
export const ImportJson = z.json();
export type ImportJson = z.infer<typeof ImportJson>;

function hasStorableText(value: ImportJson): boolean {
  if (typeof value === 'string')
    return !value.includes('\0') && value.isWellFormed();
  if (value === null || typeof value !== 'object') return true;
  if (Array.isArray(value)) return value.every(hasStorableText);
  return Object.entries(value).every(
    ([key, entry]) => hasStorableText(key) && hasStorableText(entry),
  );
}

/** PostgreSQL jsonb rejects NUL and unpaired surrogates in keys and values. */
export const StorableImportJson = ImportJson.refine(hasStorableText, {
  error: 'Invalid import text',
});

// z.json() omits own __proto__ keys. Keep a copy of the submitted JSON so
// strict connector and review schemas can check every key, even nested ones.
function submittedImportJson(schema: z.ZodType<ImportJson>) {
  return z.transform((input: ImportJson, ctx) => {
    const result = schema.safeParse(input);
    if (!result.success) {
      for (const issue of result.error.issues) ctx.addIssue({ ...issue });
      return z.NEVER;
    }
    try {
      return structuredClone(input);
    } catch {
      // A non-JSON command caller can supply an uncloneable value at a skipped key.
      ctx.addIssue({ code: 'custom', message: 'Invalid import JSON' });
      return z.NEVER;
    }
  });
}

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

/** Equality for source-scoped identifiers in in-memory lookups. */
export function externalKeyId(key: ExternalKey): string {
  return JSON.stringify([key.sourceId.toLowerCase(), key.type, key.id]);
}

/**
 * Persisted progress uses the run status vocabulary for its phase.
 * Optional properties are omitted when absent.
 */
export const ImportRunProgress = z
  .strictObject({
    phase: z.enum(IMPORT_RUN_STATUSES, { error: 'Invalid import phase' }),
    sourceId: id.optional(),
    mappingId: id.optional(),
    done: count,
    total: count.optional(),
  })
  .refine(({ phase, mappingId }) => !mappingId || phase === 'mapping', {
    error: 'Invalid mapping pass',
  })
  .transform(
    ({
      phase,
      sourceId,
      mappingId,
      done,
      total,
    }): {
      phase: ImportRunStatus;
      sourceId?: string;
      mappingId?: string;
      done: number;
      total?: number;
    } => ({
      phase,
      ...(sourceId === undefined ? {} : { sourceId }),
      ...(mappingId === undefined ? {} : { mappingId }),
      done,
      ...(total === undefined ? {} : { total }),
    }),
  );
export type ImportRunProgress = z.infer<typeof ImportRunProgress>;

/** Closed snapshot upload IDs keyed by source ID, retained across a wipe. */
export const ImportRunUploads = z.record(
  z.uuid().lowercase(),
  z.uuid().lowercase(),
);
export type ImportRunUploads = z.infer<typeof ImportRunUploads>;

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
  /** Planned writes per entity table. Only commit can report their outcomes. */
  planned: z
    .record(z.string().regex(/^[a-z][a-z0-9_]{0,62}$/), count)
    .optional(),
  reviews: z.record(z.string(), ImportReviewCounts),
  /** Source record counts with no product equivalent, keyed by record kind. */
  dropped: z.record(z.string().regex(/^[a-z]+\.[a-z_]+$/), count).optional(),
});
export type ImportRunCounts = z.infer<typeof ImportRunCounts>;

export const ImportFingerprint = z
  .string({ error: 'Invalid fingerprint' })
  .regex(/^[0-9a-f]{64}$/, { error: 'Invalid fingerprint' });
export type ImportFingerprint = z.infer<typeof ImportFingerprint>;

/** Personal fields permitted in an admin identity preview. */
export const ImportIdentityPreview = z.strictObject({
  displayName: z.string().min(1),
  emails: z.array(z.string()),
  context: z.string().max(200),
});

/** A target is the elected external key and the exact reviewed base cluster.
 * The profile must never save a run-local row ID or personal display text. */
const clusterTarget = z.strictObject({
  clusterKey: ExternalKey,
  clusterRevision: ImportFingerprint,
});
export const ImportClusterPreview = ImportIdentityPreview.extend(
  clusterTarget.shape,
);
export type ImportClusterPreview = z.infer<typeof ImportClusterPreview>;
export const ImportClusterLink = clusterTarget.extend({
  action: z.literal('link'),
});
export const ImportUnmatched = {
  kind: 'identity.unmatched',
  proposal: ImportIdentityPreview.extend({
    // Absent on previews saved before manual links were available.
    clusterKey: ExternalKey.optional(),
    conflict: z.boolean().optional(),
  }),
  value: z.union([z.enum(['create', 'skip']), ImportClusterLink]),
} as const;

/** Manual links terminate at an independent, included identity. */
export function availableImportCluster(
  choice: z.output<typeof ImportUnmatched.value> | undefined,
): choice is 'create' | undefined {
  return choice === undefined || choice === 'create';
}

const label = z
  .string()
  .trim()
  .min(1)
  .refine(hasStorableText, { error: 'Invalid import label' });
const sourceConfig = submittedImportJson(StorableImportJson);
const sourceId = z.uuid().toLowerCase();
const runId = z.uuid().toLowerCase();
const reviewItemId = z.uuid().toLowerCase();

export const EnsureImportProfileInput = z.strictObject({
  preset: z.enum(PROFILE_PRESETS),
});
export type EnsureImportProfileInput = z.infer<typeof EnsureImportProfileInput>;
export const CreateImportSourceInput = z.strictObject({
  connector: z.enum(CONNECTOR_KINDS),
  label,
  config: sourceConfig,
});
export type CreateImportSourceInput = z.infer<typeof CreateImportSourceInput>;
export const UpdateImportSourceInput = z.strictObject({
  sourceId,
  label: label.optional(),
  config: sourceConfig.optional(),
});
export type UpdateImportSourceInput = z.infer<typeof UpdateImportSourceInput>;
export const ImportSourceInput = z.strictObject({ sourceId });
export type ImportSourceInput = z.infer<typeof ImportSourceInput>;
export const SetImportSourceSecretInput = ImportSourceInput.extend({
  secretRef: z.string(),
  // The API observes this state before creating a new secret outside Postgres.
  expected: z
    .strictObject({
      connector: z.enum(CONNECTOR_KINDS),
      config: z.record(z.string(), ImportJson),
      secretRef: z.string().nullable(),
    })
    .optional(),
});
export type SetImportSourceSecretInput = z.infer<
  typeof SetImportSourceSecretInput
>;
export const StartImportRunInput = z
  .strictObject({
    mode: z.enum(IMPORT_RUN_MODES),
    autoCommit: z.boolean(),
    wipe: z.boolean().default(false),
    confirmSlug: z.string().optional(),
  })
  .refine(({ wipe, mode }) => !wipe || mode === 'replay', {
    path: ['mode'],
    error: 'Wiping requires replay mode',
  });
export type StartImportRunInput = z.infer<typeof StartImportRunInput>;
export const ImportRunInput = z.strictObject({ runId });
export type ImportRunInput = z.infer<typeof ImportRunInput>;
export function importDecisionBatch<T extends z.ZodType>(value: T) {
  return z.array(z.strictObject({ reviewItemId, value })).min(1).max(500);
}
const reviewInput = ImportRunInput.extend({
  expectedReviewRevision: z.uuid().toLowerCase().optional().meta({
    description: 'Reject the batch if this review pass is no longer current.',
  }),
});
export const RecordImportDecisionsInput = reviewInput.extend({
  // Validate PostgreSQL text after the kind schema so errors carry the batch index.
  decisions: importDecisionBatch(submittedImportJson(ImportJson)),
});
export type RecordImportDecisionsInput = z.infer<
  typeof RecordImportDecisionsInput
>;
export const ResetImportDecisionsInput = reviewInput.extend({
  reviewItemIds: z.array(reviewItemId).min(1).max(500),
});
export type ResetImportDecisionsInput = z.infer<
  typeof ResetImportDecisionsInput
>;

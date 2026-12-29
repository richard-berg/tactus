// Imports (ADR-024, domain model §10).
//
// Enum CHECKs and the active-run index predicate use literal lists because
// Drizzle Kit cannot inline bound values into schema expressions.
//
// Connector configuration and review payloads are validated by their
// registered schemas. Fetched records live exclusively in object storage.
import type {
  ConnectionStatus,
  ConnectorKind,
  ImportClusterPreview,
  ImportDecisionValue,
  ImportErrorCode,
  ImportReviewProposal,
  ImportRunCounts,
  ImportRunMode,
  ImportRunProgress,
  ImportRunStatus,
  ImportRunUploads,
  ImportSourceConfig,
  ProfilePreset,
  ReviewItemStatus,
} from '@tactus/domain';
import { sql } from 'drizzle-orm';
import { boolean, check, jsonb, text, uuid } from 'drizzle-orm/pg-core';
import {
  dataClass,
  tenantForeignKey,
  tenantIndex,
  tenantTable,
  tenantUniqueIndex,
} from '../conventions.ts';
import { instant } from '../temporal.ts';

/** One saved set of import decisions per org. */
export const importProfile = tenantTable(
  'import_profile',
  {
    preset: dataClass(
      'directory',
      text('preset').$type<ProfilePreset>().notNull(),
    ),
  },
  (t) => [
    tenantUniqueIndex(t, 'import_profile_org_idx').on(),
    // Mirrors PROFILE_PRESETS.
    check(
      'import_profile_preset_check',
      sql`${t.preset} in ('generic', 'cantori')`,
    ),
  ],
);

/** One source per connector per org. */
export const importSource = tenantTable(
  'import_source',
  {
    profileId: dataClass('directory', uuid('profile_id').notNull()),
    connector: dataClass(
      'directory',
      text('connector').$type<ConnectorKind>().notNull(),
    ),
    label: dataClass('directory', text('label').notNull()),
    /** Validated by the connector's configSchema on every write. */
    config: dataClass(
      'directory',
      jsonb('config').$type<ImportSourceConfig>().notNull(),
    ),
    /** Opaque SecretStore reference. NULL until credentials are set. */
    secretRef: dataClass('directory', text('secret_ref')),
    connectionStatus: dataClass(
      'directory',
      text('connection_status').$type<ConnectionStatus>().notNull(),
    ),
    connectionCheckedAt: dataClass(
      'directory',
      instant('connection_checked_at'),
    ),
    lastFetchedAt: dataClass('directory', instant('last_fetched_at')),
  },
  (t) => [
    tenantForeignKey(t, {
      columns: [t.profileId],
      foreignTable: importProfile,
    }),
    tenantUniqueIndex(t, 'import_source_connector_idx').on(t.connector),
    // Mirrors CONNECTOR_KINDS.
    check(
      'import_source_connector_check',
      sql`${t.connector} in ('choirgenius', 'monday')`,
    ),
    // Mirrors CONNECTION_STATUSES.
    check(
      'import_source_connection_status_check',
      sql`${t.connectionStatus} in (
        'untested', 'ok', 'auth_failed', 'unreachable', 'error'
      )`,
    ),
  ],
);

/** Run history survives an evaluation wipe. */
export const importRun = tenantTable(
  'import_run',
  {
    profileId: dataClass('directory', uuid('profile_id').notNull()),
    /** The initiating actor's ID survives removal of their org_person row. */
    startedBy: dataClass('directory', uuid('started_by').notNull()),
    status: dataClass(
      'directory',
      text('status').$type<ImportRunStatus>().notNull(),
    ),
    mode: dataClass('directory', text('mode').$type<ImportRunMode>().notNull()),
    autoCommit: dataClass('directory', boolean('auto_commit').notNull()),
    wipe: dataClass('directory', boolean('wipe').notNull().default(false)),
    wipedAt: dataClass('directory', instant('wiped_at')),
    /** Mapping inputs survive edits to the org and retries after a partial
     * commit. Both are NULL until the next mapping of a pre-upgrade run. */
    orgName: dataClass('directory', text('org_name')),
    timeZone: dataClass('directory', text('time_zone')),
    startedAt: dataClass('directory', instant('started_at').notNull()),
    finishedAt: dataClass('directory', instant('finished_at')),
    progress: dataClass(
      'directory',
      jsonb('progress').$type<ImportRunProgress>().notNull(),
    ),
    uploads: dataClass(
      'directory',
      jsonb('uploads').$type<ImportRunUploads>().notNull().default({}),
    ),
    counts: dataClass(
      'directory',
      jsonb('counts').$type<ImportRunCounts>().notNull(),
    ),
    errorCode: dataClass(
      'directory',
      text('error_code').$type<ImportErrorCode>(),
    ),
  },
  (t) => [
    tenantForeignKey(t, {
      columns: [t.profileId],
      foreignTable: importProfile,
    }),
    // Mirrors ACTIVE_RUN_STATUSES. Terminal runs release the unique key.
    tenantUniqueIndex(t, 'import_run_active_idx')
      .on()
      .where(
        sql`${t.status} in (
          'queued', 'fetching', 'mapping', 'awaiting_review', 'committing'
        )`,
      ),
    tenantIndex(t, 'import_run_started_idx').on(t.startedAt),
    check(
      'import_run_org_snapshot_check',
      sql`(${t.orgName} is null) = (${t.timeZone} is null)`,
    ),
    // Mirrors IMPORT_RUN_STATUSES.
    check(
      'import_run_status_check',
      sql`${t.status} in (
        'queued', 'fetching', 'mapping', 'awaiting_review',
        'committing', 'committed', 'failed', 'cancelled'
      )`,
    ),
    // Mirrors IMPORT_RUN_MODES.
    check('import_run_mode_check', sql`${t.mode} in ('initial', 'replay')`),
    // Mirrors IMPORT_ERROR_CODES. NULL is allowed.
    check(
      'import_run_error_code_check',
      sql`${t.errorCode} in (
        'auth_failed', 'unreachable', 'blocked_address', 'rate_limited',
        'timeout', 'too_large', 'unexpected_response', 'credentials_missing',
        'connector_disabled', 'cancelled', 'commit_conflict', 'internal'
      )`,
    ),
    // Only failed runs may carry an error code.
    check(
      'import_run_error_code_status_check',
      sql`${t.errorCode} is null or ${t.status} = 'failed'`,
    ),
  ],
);

/**
 * The saved decision for a subject. Replay also requires a matching
 * fingerprint and a value accepted by the current review-kind schema.
 */
export const importDecision = tenantTable(
  'import_decision',
  {
    profileId: dataClass('directory', uuid('profile_id').notNull()),
    /** Registered review kind. */
    kind: dataClass('directory', text('kind').notNull()),
    /** Derived external IDs can contain personal data. */
    subjectKey: dataClass('personal', text('subject_key').notNull()),
    fingerprint: dataClass('directory', text('fingerprint').notNull()),
    /** IDs, enum values and admin-entered labels only. */
    value: dataClass(
      'directory',
      jsonb('value').$type<ImportDecisionValue>().notNull(),
    ),
  },
  (t) => [
    tenantForeignKey(t, {
      columns: [t.profileId],
      foreignTable: importProfile,
    }),
    tenantUniqueIndex(t, 'import_decision_key_idx').on(
      t.profileId,
      t.kind,
      t.subjectKey,
    ),
    check(
      'import_decision_fingerprint_check',
      sql`${t.fingerprint} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);

/** Pageable preview of every proposal made during a mapping run. */
export const importReviewItem = tenantTable(
  'import_review_item',
  {
    runId: dataClass('directory', uuid('run_id').notNull()),
    /** Registered review kind. */
    kind: dataClass('directory', text('kind').notNull()),
    subjectKey: dataClass('personal', text('subject_key').notNull()),
    fingerprint: dataClass('directory', text('fingerprint').notNull()),
    blocking: dataClass('directory', boolean('blocking').notNull()),
    status: dataClass(
      'directory',
      text('status').$type<ReviewItemStatus>().notNull(),
    ),
    /** The registered proposal schema must exclude sensitive fields. */
    proposal: dataClass(
      'personal',
      jsonb('proposal').$type<ImportReviewProposal>().notNull(),
    ),
    /** Validated by the same value schema as import_decision.value. */
    defaultValue: dataClass(
      'directory',
      jsonb('default_value').$type<ImportDecisionValue>().notNull(),
    ),
    sortKey: dataClass('directory', text('sort_key').notNull()),
  },
  (t) => [
    tenantForeignKey(t, {
      columns: [t.runId],
      foreignTable: importRun,
    }),
    tenantUniqueIndex(t, 'import_review_item_key_idx').on(
      t.runId,
      t.kind,
      t.subjectKey,
    ),
    tenantIndex(t, 'import_review_item_sort_idx').on(
      t.runId,
      t.kind,
      t.status,
      t.sortKey,
    ),
    // Mirrors REVIEW_ITEM_STATUSES.
    check(
      'import_review_item_status_check',
      sql`${t.status} in ('pending', 'decided', 'defaulted')`,
    ),
    check(
      'import_review_item_fingerprint_check',
      sql`${t.fingerprint} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);

/** The current run's identity picker. Kept apart from actionable review
 * items and counts, and replaced under the same run lock as the preview. */
export const importReviewCluster = tenantTable(
  'import_review_cluster',
  {
    runId: dataClass('directory', uuid('run_id').notNull()),
    clusterRevision: dataClass('directory', text('cluster_revision').notNull()),
    preview: dataClass(
      'personal',
      jsonb('preview')
        .$type<Omit<ImportClusterPreview, 'clusterRevision'>>()
        .notNull(),
    ),
  },
  (t) => [
    tenantForeignKey(t, {
      columns: [t.runId],
      foreignTable: importRun,
    }),
    tenantUniqueIndex(t, 'import_review_cluster_revision_idx').on(
      t.runId,
      t.clusterRevision,
    ),
    tenantIndex(t, 'import_review_cluster_page_idx').on(t.runId, t.id),
    check(
      'import_review_cluster_revision_check',
      sql`${t.clusterRevision} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);

/**
 * Invariant NEW-51-1. Each external key identifies at most one entity
 * within a source. Multiple keys may identify the same entity.
 */
export const externalRef = tenantTable(
  'external_ref',
  {
    sourceId: dataClass('directory', uuid('source_id').notNull()),
    /** Resuming a partial commit must use only earlier identity anchors.
     * NULL for bindings made before run provenance was recorded. */
    createdInRunId: dataClass('directory', uuid('created_in_run_id')),
    /** Preserve the original anchor when a later import adds aliases.
     * Earlier rows retain their original primary-key precedence. */
    createdAsAlias: dataClass(
      'directory',
      boolean('created_as_alias').notNull().default(false),
    ),
    /** Last committed primary for a person. The selected key can have
     * started as an alias when an older source record disappears. */
    personPrimary: dataClass(
      'directory',
      boolean('person_primary').notNull().default(false),
    ),
    externalType: dataClass('directory', text('external_type').notNull()),
    /** Derived source keys can contain personal data. */
    externalId: dataClass('personal', text('external_id').notNull()),
    entityType: dataClass('directory', text('entity_type').notNull()),
    /** Polymorphic target. The commit engine checks the entity. */
    entityId: dataClass('directory', uuid('entity_id').notNull()),
  },
  (t) => [
    tenantForeignKey(t, {
      columns: [t.sourceId],
      foreignTable: importSource,
    }),
    tenantForeignKey(t, {
      columns: [t.createdInRunId],
      foreignTable: importRun,
    }),
    tenantUniqueIndex(t, 'external_ref_key_idx').on(
      t.sourceId,
      t.externalType,
      t.externalId,
    ),
    tenantIndex(t, 'external_ref_entity_idx').on(t.entityType, t.entityId),
    tenantUniqueIndex(t, 'external_ref_person_primary_idx')
      .on(t.entityId)
      .where(sql`${t.personPrimary}`),
    check(
      'external_ref_person_primary_check',
      sql`not ${t.personPrimary} or ${t.entityType} = 'org_person'`,
    ),
    check(
      'external_ref_external_id_check',
      sql`length(${t.externalId}) <= 512`,
    ),
  ],
);

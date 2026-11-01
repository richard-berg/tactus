// The append-only audit trail (ADR-022, #27). Rows are written only by the `tactus_audit()` trigger
// (migration 0003_audit_trail); see "Audit trail" in packages/db/README.md.
import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  text,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import {
  dataClass,
  globalTable,
  tenantIndex,
  tenantTable,
} from '../conventions.ts';
import { instant } from '../temporal.ts';

/** The columns both audit tables share, after the keys `tenantTable()` / `globalTable()` add. */
function auditColumns() {
  return {
    tableName: dataClass('directory', text('table_name').notNull()),
    rowId: dataClass('directory', uuid('row_id').notNull()),
    op: dataClass('directory', text('op').notNull()),
    // Whole rows, so they carry values of every class (decision 1).
    oldRow: dataClass('sensitive', jsonb('old_row')),
    newRow: dataClass('sensitive', jsonb('new_row')),
    changedColumns: dataClass('directory', text('changed_columns').array()),
    actorKind: dataClass('directory', text('actor_kind')),
    actorId: dataClass('directory', uuid('actor_id')),
    /** A `system` actor's purpose (#114); NULL for every other kind. */
    actorPurpose: dataClass('directory', text('actor_purpose')),
    requestId: dataClass('directory', uuid('request_id')),
    dbRole: dataClass('directory', text('db_role').notNull()),
    xactId: dataClass(
      'directory',
      bigint('xact_id', { mode: 'bigint' }).notNull(),
    ),
    xactSeq: dataClass('directory', integer('xact_seq').notNull()),
    recordedAt: dataClass('directory', instant('recorded_at').notNull()),
  };
}

function auditChecks(
  name: string,
  t: { op: AnyPgColumn; actorKind: AnyPgColumn; actorPurpose: AnyPgColumn },
) {
  return [
    check(`${name}_op_check`, sql`${t.op} in ('insert', 'update', 'delete')`),
    // Mirrors ACTOR_KINDS; checkCommandLayer() reports drift.
    check(
      `${name}_actor_kind_check`,
      sql`${t.actorKind} in ('person', 'service_account', 'credential', 'anonymous', 'system')`,
    ),
    actorPurposeCheck(name, t),
  ];
}

/** A purpose exactly when the actor is `system` (#114). Shared with `domain_event`. */
export function actorPurposeCheck(
  name: string,
  t: { actorKind: AnyPgColumn; actorPurpose: AnyPgColumn },
) {
  return check(
    `${name}_actor_purpose_check`,
    sql`(${t.actorKind} is not distinct from 'system') = (${t.actorPurpose} is not null)`,
  );
}

/** Writes to tenant tables, scoped to the written row's org by `tenant_isolation`. */
export const auditLog = tenantTable('audit_log', auditColumns(), (t) => [
  tenantIndex(t, 'audit_log_row_idx').on(t.tableName, t.rowId),
  ...auditChecks('audit_log', t),
]);

/** Writes to global tables. The app role can't read it. */
export const globalAuditLog = globalTable(
  'global_audit_log',
  auditColumns(),
  (t) => [
    index('global_audit_log_row_idx').on(t.tableName, t.rowId),
    ...auditChecks('global_audit_log', t),
  ],
);

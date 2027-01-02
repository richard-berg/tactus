// The attendance policy (domain model §9, #62): one escalation ladder per ensemble, with its at-risk
// settings, and the ladder's steps. See "Attendance policy" in packages/db/README.md. The
// `attendance_policy.configure` command keeps thresholds increasing with `position`.
//
// The scope check's list is a literal that mirrors ESCALATION_SCOPES in @tactus/domain;
// packages/test-db/src/attendance-policy.test.ts compares them.
import type { AttendancePolicy } from '@tactus/domain';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  integer,
  jsonb,
  numeric,
  text,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  dataClass,
  tenantForeignKey,
  tenantTable,
  tenantUniqueIndex,
} from '../conventions.ts';
import { instant } from '../temporal.ts';
import { production } from './schedule.ts';
import { ensemble } from './structure.ts';

/** A threshold: `numeric(6,2)`, read as an exact decimal string such as `'3.00'`. */
const threshold = (name: string) =>
  numeric(name, { precision: 6, scale: 2, mode: 'string' });

export const escalationLadder = tenantTable(
  'escalation_ladder',
  {
    ensembleId: dataClass('directory', uuid('ensemble_id').notNull()),
    name: dataClass('directory', text('name').notNull()),
    scope: dataClass('directory', text('scope').notNull()),
    /** Set exactly for the `rolling_window` scope. */
    windowDays: dataClass('directory', integer('window_days')),
    /** NULL means there's no at-risk list. */
    atRiskThreshold: dataClass('directory', threshold('at_risk_threshold')),
    atRiskCountsProjected: dataClass(
      'directory',
      boolean('at_risk_counts_projected').notNull().default(true),
    ),
  },
  (t) => [
    tenantForeignKey(t, { columns: [t.ensembleId], foreignTable: ensemble }),
    tenantUniqueIndex(t, 'escalation_ladder_ensemble_uq').on(t.ensembleId),
    check(
      'escalation_ladder_name_check',
      sql`char_length(${t.name}) between 1 and 80`,
    ),
    // Mirrors ESCALATION_SCOPES.
    check(
      'escalation_ladder_scope_check',
      sql`${t.scope} in ('production', 'season', 'rolling_window')`,
    ),
    check(
      'escalation_ladder_window_check',
      sql`(${t.windowDays} is not null) = (${t.scope} = 'rolling_window') and ${t.windowDays} between 1 and 366`,
    ),
    check('escalation_ladder_at_risk_check', sql`${t.atRiskThreshold} > 0`),
  ],
);

export const escalationStep = tenantTable(
  'escalation_step',
  {
    ladderId: dataClass('directory', uuid('ladder_id').notNull()),
    /** 1-based. */
    position: dataClass('directory', integer('position').notNull()),
    threshold: dataClass('directory', threshold('threshold').notNull()),
    name: dataClass('directory', text('name').notNull()),
    /** Org policy text, plain; renderers escape it. */
    guidance: dataClass('directory', text('guidance').notNull()),
  },
  (t) => [
    tenantForeignKey(t, {
      columns: [t.ladderId],
      foreignTable: escalationLadder,
    }),
    tenantUniqueIndex(t, 'escalation_step_position_uq').on(
      t.ladderId,
      t.position,
    ),
    check('escalation_step_position_check', sql`${t.position} >= 1`),
    check('escalation_step_threshold_check', sql`${t.threshold} > 0`),
    check(
      'escalation_step_name_check',
      sql`char_length(${t.name}) between 1 and 80`,
    ),
    check(
      'escalation_step_guidance_check',
      sql`char_length(${t.guidance}) <= 2000`,
    ),
  ],
);

/** Snapshots of directory-only ladder settings, captured with the configuration event. */
export const attendancePolicyVersion = tenantTable(
  'attendance_policy_version',
  {
    ladderId: dataClass('directory', uuid('ladder_id').notNull()),
    revision: dataClass('directory', integer('revision').notNull()),
    effectiveAt: dataClass('directory', instant('effective_at').notNull()),
    recordedAt: dataClass('directory', instant('recorded_at').notNull()),
    baseline: dataClass('directory', boolean('baseline').notNull()),
    definition: dataClass(
      'directory',
      jsonb('definition').$type<AttendancePolicy>().notNull(),
    ),
  },
  (t) => [
    // A pre-upgrade evaluation wipe deletes the ladder directly.
    tenantForeignKey(t, {
      columns: [t.ladderId],
      foreignTable: escalationLadder,
    }).onDelete('cascade'),
    tenantUniqueIndex(t, 'attendance_policy_revision_uq').on(
      t.ladderId,
      t.revision,
    ),
    check(
      'attendance_policy_revision_check',
      sql`${t.revision} >= 1 and (not ${t.baseline} or ${t.revision} = 1)`,
    ),
  ],
);

export const attendancePolicyAdoption = tenantTable(
  'attendance_policy_adoption',
  {
    versionId: dataClass('directory', uuid('version_id').notNull()),
    productionId: dataClass('directory', uuid('production_id').notNull()),
  },
  (t) => [
    tenantForeignKey(t, {
      columns: [t.versionId],
      foreignTable: attendancePolicyVersion,
    }).onDelete('cascade'),
    tenantForeignKey(t, {
      columns: [t.productionId],
      foreignTable: production,
    }).onDelete('cascade'),
    tenantUniqueIndex(t, 'attendance_policy_adoption_uq').on(
      t.versionId,
      t.productionId,
    ),
  ],
);

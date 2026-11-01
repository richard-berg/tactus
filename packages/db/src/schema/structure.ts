// Structure (domain model §2, #31): ensembles, sections and their hierarchy, time-ranged section
// assignments, and seasons. See "Structure" in packages/db/README.md. Migration
// `structure_constraints` adds what Drizzle can't express: the two exclusion constraints, the fact
// recipe on `section_assignment`, and the section cycle trigger.
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  integer,
  text,
  uuid,
  type PgTableExtraConfigValue,
} from 'drizzle-orm/pg-core';
import {
  dataClass,
  tenantForeignKey,
  tenantIndex,
  tenantTable,
  tenantUnique,
  tenantUniqueIndex,
} from '../conventions.ts';
import { instant, instantRange, plainDate } from '../temporal.ts';
import { orgPerson } from './people.ts';

export const ensemble = tenantTable(
  'ensemble',
  {
    name: dataClass('directory', text('name').notNull()),
    /** At most one per org; the commands keep exactly one once any ensemble exists. */
    isDefault: dataClass(
      'directory',
      boolean('is_default').notNull().default(false),
    ),
  },
  (t) => [
    tenantUniqueIndex(t, 'ensemble_name_idx').on(t.name),
    tenantUniqueIndex(t, 'ensemble_default_idx')
      .on(t.isDefault)
      .where(sql`${t.isDefault}`),
  ],
);

/** A definition, not a fact: renaming or recoloring it keeps its history in the audit log only. */
export const section = tenantTable(
  'section',
  {
    ensembleId: dataClass('directory', uuid('ensemble_id').notNull()),
    name: dataClass('directory', text('name').notNull()),
    /** Such as `S1`. */
    abbreviation: dataClass('directory', text('abbreviation')),
    /** Lower-case `#rrggbb`. */
    color: dataClass('directory', text('color').notNull()),
    /** Order among siblings. */
    sortOrder: dataClass('directory', integer('sort_order').notNull()),
    /** NULL for a top-level section. The parent is in the same ensemble. */
    parentSectionId: dataClass('directory', uuid('parent_section_id')),
    /** NULL while active. A retired section keeps its assignments. */
    retiredAt: dataClass('directory', instant('retired_at')),
  },
  // Annotated, because it refers to section itself.
  (t): PgTableExtraConfigValue[] => [
    tenantForeignKey(t, { columns: [t.ensembleId], foreignTable: ensemble }),
    tenantUniqueIndex(t, 'section_name_idx').on(t.ensembleId, t.name),
    // The target of every same-ensemble reference: the parent below, assignments, and #33's
    // production section overrides.
    tenantUnique(t, 'section_ensemble_key').on(t.id, t.ensembleId),
    tenantForeignKey(t, {
      name: 'section_parent_fkey',
      columns: [t.parentSectionId, t.ensembleId],
      foreignTable: section,
      foreignColumns: [section.id, section.ensembleId],
    }),
    tenantIndex(t, 'section_parent_idx').on(t.parentSectionId),
    check('section_color_check', sql`${t.color} ~ '^#[0-9a-f]{6}$'`),
    check('section_parent_check', sql`${t.parentSectionId} <> ${t.id}`),
  ],
);

/** A person's section in an ensemble over time (a time-ranged fact, #29). */
export const sectionAssignment = tenantTable(
  'section_assignment',
  {
    orgPersonId: dataClass('directory', uuid('org_person_id').notNull()),
    ensembleId: dataClass('directory', uuid('ensemble_id').notNull()),
    sectionId: dataClass('directory', uuid('section_id').notNull()),
    validDuring: dataClass('directory', instantRange('valid_during').notNull()),
  },
  (t) => [
    tenantForeignKey(t, { columns: [t.orgPersonId], foreignTable: orgPerson }),
    // The section belongs to the assignment's ensemble.
    tenantForeignKey(t, {
      columns: [t.sectionId, t.ensembleId],
      foreignTable: section,
      foreignColumns: [section.id, section.ensembleId],
    }),
    tenantIndex(t, 'section_assignment_section_idx').on(t.sectionId),
  ],
);

/** A named range of local dates, inclusive at both ends, in the org's time zone (X3). */
export const season = tenantTable(
  'season',
  {
    name: dataClass('directory', text('name').notNull()),
    /** The first day. */
    startsOn: dataClass('directory', plainDate('starts_on').notNull()),
    /** The last day (inclusive). */
    endsOn: dataClass('directory', plainDate('ends_on').notNull()),
  },
  (t) => [
    tenantUniqueIndex(t, 'season_name_idx').on(t.name),
    tenantIndex(t, 'season_starts_idx').on(t.startsOn),
    check('season_dates_check', sql`${t.endsOn} >= ${t.startsOn}`),
  ],
);

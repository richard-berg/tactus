// Auditions (domain model §6, #36): org-named audition stages and auditions. See "Auditions" in
// packages/db/README.md. One audition per (org_person, ensemble, season): a person who re-inquires in
// the same season moves the same audition back through the stages, and the audit log keeps the path.
//
// The category check lists literals, because Drizzle Kit can't inline bound values into a CHECK. It
// mirrors AUDITION_CATEGORIES in @tactus/domain; packages/test-db/src/auditions.test.ts compares them.
import { sql } from 'drizzle-orm';
import { check, integer, text, uuid } from 'drizzle-orm/pg-core';
import {
  dataClass,
  tenantForeignKey,
  tenantIndex,
  tenantTable,
  tenantUniqueIndex,
} from '../conventions.ts';
import { instant } from '../temporal.ts';
import { orgPerson } from './people.ts';
import { ensemble, season, section } from './structure.ts';

/** An org-named audition stage. Its category is locked once any audition uses it (decision 4). */
export const auditionStageDef = tenantTable(
  'audition_stage_def',
  {
    name: dataClass('directory', text('name').notNull()),
    sortOrder: dataClass('directory', integer('sort_order').notNull()),
    category: dataClass('directory', text('category').notNull()),
  },
  (t) => [
    tenantUniqueIndex(t, 'audition_stage_def_name_idx').on(t.name),
    // Mirrors AUDITION_CATEGORIES.
    check(
      'audition_stage_def_category_check',
      sql`${t.category} in ('inquiry', 'scheduled', 'auditioned', 'accepted', 'waitlisted', 'declined', 'withdrawn')`,
    ),
  ],
);

export const audition = tenantTable(
  'audition',
  {
    orgPersonId: dataClass('directory', uuid('org_person_id').notNull()),
    ensembleId: dataClass('directory', uuid('ensemble_id').notNull()),
    seasonId: dataClass('directory', uuid('season_id').notNull()),
    /** The current stage; its history is the audit log. */
    auditionStageDefId: dataClass(
      'directory',
      uuid('audition_stage_def_id').notNull(),
    ),
    /** The voice part auditioned for, in the audition's ensemble. */
    sectionId: dataClass('directory', uuid('section_id')),
    /** When they first inquired. */
    inquiredAt: dataClass('directory', instant('inquired_at')),
    scheduledAt: dataClass('directory', instant('scheduled_at')),
    /** Not `notes`: redaction is by key, and a bare `notes` would redact every `notes` field. */
    auditionNotes: dataClass('sensitive', text('audition_notes')),
  },
  (t) => [
    tenantForeignKey(t, { columns: [t.orgPersonId], foreignTable: orgPerson }),
    tenantForeignKey(t, { columns: [t.ensembleId], foreignTable: ensemble }),
    tenantForeignKey(t, { columns: [t.seasonId], foreignTable: season }),
    tenantForeignKey(t, {
      columns: [t.auditionStageDefId],
      foreignTable: auditionStageDef,
    }),
    // The voice part is in the audition's ensemble.
    tenantForeignKey(t, {
      name: 'audition_section_fkey',
      columns: [t.sectionId, t.ensembleId],
      foreignTable: section,
      foreignColumns: [section.id, section.ensembleId],
    }),
    tenantUniqueIndex(t, 'audition_key').on(
      t.orgPersonId,
      t.ensembleId,
      t.seasonId,
    ),
    tenantIndex(t, 'audition_season_stage_idx').on(
      t.seasonId,
      t.auditionStageDefId,
    ),
  ],
);

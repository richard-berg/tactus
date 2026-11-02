// Rosters (domain model §3, #33): roster state definitions, time-ranged roster entries, per-event
// overrides, and production section overrides. See "Rosters" in packages/db/README.md. Migration
// `rosters_constraints` adds the fact recipe on `roster_entry`. The effective-status and
// effective-section rules are SQL builders in ../queries/rosters.ts.
//
// The check constraints' lists are literals, because Drizzle Kit can't inline bound values into a
// CHECK. They mirror ROSTER_CATEGORIES and OVERRIDE_CATEGORIES in @tactus/domain;
// packages/test-db/src/rosters.test.ts compares them.
import { sql } from 'drizzle-orm';
import { check, integer, text, uuid } from 'drizzle-orm/pg-core';
import {
  dataClass,
  tenantForeignKey,
  tenantIndex,
  tenantTable,
  tenantUniqueIndex,
} from '../conventions.ts';
import { instantRange } from '../temporal.ts';
import { orgPerson } from './people.ts';
import { event, production } from './schedule.ts';
import { section } from './structure.ts';

/** An org-named roster state. Its category is locked once any entry uses it (decision 7). */
export const rosterStateDef = tenantTable(
  'roster_state_def',
  {
    name: dataClass('directory', text('name').notNull()),
    /** Lower-case `#rrggbb`. */
    color: dataClass('directory', text('color').notNull()),
    sortOrder: dataClass('directory', integer('sort_order').notNull()),
    category: dataClass('directory', text('category').notNull()),
  },
  (t) => [
    tenantUniqueIndex(t, 'roster_state_def_name_idx').on(t.name),
    check('roster_state_def_color_check', sql`${t.color} ~ '^#[0-9a-f]{6}$'`),
    // Mirrors ROSTER_CATEGORIES.
    check(
      'roster_state_def_category_check',
      sql`${t.category} in ('candidate', 'on_roster', 'off_roster')`,
    ),
  ],
);

/** A person's roster state in a production over time (a time-ranged fact, #29). */
export const rosterEntry = tenantTable(
  'roster_entry',
  {
    orgPersonId: dataClass('directory', uuid('org_person_id').notNull()),
    productionId: dataClass('directory', uuid('production_id').notNull()),
    rosterStateDefId: dataClass(
      'directory',
      uuid('roster_state_def_id').notNull(),
    ),
    validDuring: dataClass('directory', instantRange('valid_during').notNull()),
  },
  (t) => [
    tenantForeignKey(t, { columns: [t.orgPersonId], foreignTable: orgPerson }),
    tenantForeignKey(t, {
      columns: [t.productionId],
      foreignTable: production,
    }),
    tenantForeignKey(t, {
      columns: [t.rosterStateDefId],
      foreignTable: rosterStateDef,
    }),
    tenantIndex(t, 'roster_entry_production_idx').on(t.productionId),
    tenantIndex(t, 'roster_entry_state_idx').on(t.rosterStateDefId),
  ],
);

/**
 * Per-date casting: the person is on or off the roster for one event of a production, whatever their
 * entry says. Not time-ranged; its history is the audit log.
 */
export const rosterEventOverride = tenantTable(
  'roster_event_override',
  {
    orgPersonId: dataClass('directory', uuid('org_person_id').notNull()),
    eventId: dataClass('directory', uuid('event_id').notNull()),
    /** The event's production, kept in step by the cascade (decision 5). */
    productionId: dataClass('directory', uuid('production_id').notNull()),
    category: dataClass('directory', text('category').notNull()),
  },
  (t) => [
    tenantForeignKey(t, { columns: [t.orgPersonId], foreignTable: orgPerson }),
    // The event belongs to this production, so a standalone event can't have one. Moving the event to
    // another production carries its overrides along; making it standalone fails (23502).
    tenantForeignKey(t, {
      name: 'roster_event_override_event_fkey',
      columns: [t.eventId, t.productionId],
      foreignTable: event,
      foreignColumns: [event.id, event.productionId],
    }).onUpdate('cascade'),
    tenantUniqueIndex(t, 'roster_event_override_key').on(
      t.orgPersonId,
      t.eventId,
    ),
    tenantIndex(t, 'roster_event_override_event_idx').on(t.eventId),
    // Mirrors OVERRIDE_CATEGORIES.
    check(
      'roster_event_override_category_check',
      sql`${t.category} in ('on_roster', 'off_roster')`,
    ),
  ],
);

/** A person's section in one production, overriding their section assignment (invariant 11). */
export const productionSectionOverride = tenantTable(
  'production_section_override',
  {
    orgPersonId: dataClass('directory', uuid('org_person_id').notNull()),
    productionId: dataClass('directory', uuid('production_id').notNull()),
    /** The production's ensemble, kept in step by the cascade (decision 6). */
    ensembleId: dataClass('directory', uuid('ensemble_id').notNull()),
    sectionId: dataClass('directory', uuid('section_id').notNull()),
  },
  (t) => [
    tenantForeignKey(t, { columns: [t.orgPersonId], foreignTable: orgPerson }),
    // A change of the production's ensemble cascades here, and the section reference below then
    // fails (23503), so a production with overrides can't change ensemble.
    tenantForeignKey(t, {
      name: 'production_section_override_production_fkey',
      columns: [t.productionId, t.ensembleId],
      foreignTable: production,
      foreignColumns: [production.id, production.ensembleId],
    }).onUpdate('cascade'),
    // Invariant 11: the section is in the production's ensemble.
    tenantForeignKey(t, {
      name: 'production_section_override_section_fkey',
      columns: [t.sectionId, t.ensembleId],
      foreignTable: section,
      foreignColumns: [section.id, section.ensembleId],
    }),
    tenantUniqueIndex(t, 'production_section_override_key').on(
      t.orgPersonId,
      t.productionId,
    ),
    tenantIndex(t, 'production_section_override_production_idx').on(
      t.productionId,
    ),
  ],
);

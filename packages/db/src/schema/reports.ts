import type { PipelineEmphasis, PipelinePresetKey } from '@tactus/domain';
import { sql } from 'drizzle-orm';
import { check, integer, text, uuid } from 'drizzle-orm/pg-core';
import {
  dataClass,
  tenantForeignKey,
  tenantTable,
  tenantUniqueIndex,
} from '../conventions.ts';
import { personGroup } from './taxonomy.ts';

export const pipelineSection = tenantTable(
  'pipeline_section',
  {
    groupId: dataClass('directory', uuid('group_id').notNull()),
    sortOrder: dataClass('directory', integer('sort_order').notNull()),
    emphasis: dataClass(
      'directory',
      text('emphasis').$type<PipelineEmphasis>().notNull(),
    ),
    presetKey: dataClass(
      'directory',
      text('preset_key').$type<PipelinePresetKey>(),
    ),
  },
  (t) => [
    tenantForeignKey(t, {
      columns: [t.groupId],
      foreignTable: personGroup,
    }).onDelete('cascade'),
    tenantUniqueIndex(t, 'pipeline_section_group_idx').on(t.groupId),
    tenantUniqueIndex(t, 'pipeline_section_order_idx').on(t.sortOrder),
    tenantUniqueIndex(t, 'pipeline_section_preset_idx')
      .on(t.presetKey)
      .where(sql`${t.presetKey} is not null`),
    // Mirrors PIPELINE_EMPHASES and PIPELINE_PRESET_KEYS.
    check(
      'pipeline_section_emphasis_check',
      sql`${t.emphasis} in ('action','info')`,
    ),
    check(
      'pipeline_section_preset_key_check',
      sql`${t.presetKey} in ('next_undecided','returners','joining_auditionees','uncommitted_auditionees','departures')`,
    ),
  ],
);

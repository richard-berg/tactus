import { z } from 'zod';
import { PersonRef } from './pre-rehearsal.ts';
import type { AudienceExpression, Expr, ProdRef } from '../audience/index.ts';

const roster = (
  kind: 'current' | 'next',
  category: 'candidate' | 'on_roster',
): Expr => ({
  kind: 'roster',
  production: { kind } satisfies ProdRef,
  state: { category },
});
const accepted: Expr = {
  kind: 'auditionStage',
  category: 'accepted',
  season: { kind: 'current' },
};
const not = (of: Expr): Expr => ({ kind: 'not', of });
const and = (...of: Expr[]): Expr => ({ kind: 'and', of });
export const PIPELINE_EMPHASES = ['action', 'info'] as const;
export type PipelineEmphasis = (typeof PIPELINE_EMPHASES)[number];
export const PIPELINE_PRESET_KEYS = [
  'next_undecided',
  'returners',
  'joining_auditionees',
  'uncommitted_auditionees',
  'departures',
] as const;
export type PipelinePresetKey = (typeof PIPELINE_PRESET_KEYS)[number];
const expressions: Record<PipelinePresetKey, AudienceExpression> = {
  next_undecided: { version: 1, root: roster('next', 'candidate') },
  returners: {
    version: 1,
    root: and(
      not(roster('current', 'on_roster')),
      roster('next', 'on_roster'),
      not(accepted),
    ),
  },
  joining_auditionees: {
    version: 1,
    root: and(
      accepted,
      not(roster('current', 'on_roster')),
      roster('next', 'on_roster'),
    ),
  },
  uncommitted_auditionees: {
    version: 1,
    root: and(
      accepted,
      not(roster('current', 'on_roster')),
      not(roster('next', 'on_roster')),
    ),
  },
  departures: {
    version: 1,
    root: and(
      roster('current', 'on_roster'),
      not(roster('next', 'on_roster')),
      not(roster('next', 'candidate')),
    ),
  },
};

export const PIPELINE_PRESETS: readonly {
  key: PipelinePresetKey;
  nameKey: `pipeline.${PipelinePresetKey}`;
  emphasis: PipelineEmphasis;
  expression: AudienceExpression;
}[] = PIPELINE_PRESET_KEYS.map((key) => ({
  key,
  nameKey: `pipeline.${key}`,
  emphasis:
    key === 'next_undecided' || key === 'uncommitted_auditionees'
      ? 'action'
      : 'info',
  expression: expressions[key],
}));

export const ProductionSummary = z.object({
  id: z.uuid(),
  name: z.string(),
  firstEventStartsAt: z.iso.datetime().nullable(),
  performanceStartsAt: z.iso.datetime().nullable(),
  seasonId: z.uuid(),
});
export type ProductionSummary = z.infer<typeof ProductionSummary>;
export const PipelineView = z.object({
  asOf: z.iso.datetime(),
  current: ProductionSummary.nullable(),
  next: ProductionSummary.nullable(),
  sections: z.array(
    z.object({
      groupId: z.uuid(),
      name: z.string(),
      emphasis: z.enum(PIPELINE_EMPHASES),
      presetKey: z.enum(PIPELINE_PRESET_KEYS).nullable(),
      members: z.array(PersonRef),
    }),
  ),
});
export type PipelineView = z.infer<typeof PipelineView>;

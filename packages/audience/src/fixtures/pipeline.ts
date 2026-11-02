import type { AudienceExpression, Expr, ProdRef } from '@tactus/domain';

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
export const pipelinePresets: Record<string, AudienceExpression> = {
  nextUndecided: { version: 1, root: roster('next', 'candidate') },
  returners: {
    version: 1,
    root: and(
      not(roster('current', 'on_roster')),
      roster('next', 'on_roster'),
      not(accepted),
    ),
  },
  joiningAuditionees: {
    version: 1,
    root: and(
      accepted,
      not(roster('current', 'on_roster')),
      roster('next', 'on_roster'),
    ),
  },
  uncommittedAuditionees: {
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

import { expect, test, vi } from 'vitest';
import { SYNTHETIC_ANCHOR } from './constants.ts';
import { generateOrg } from './generate.ts';
import type { GenerationStage } from './stages/context.ts';
import { canonical } from './testing/helpers.ts';

test('an extra stage drawing randomness and IDs leaves the entire tiny plan unchanged', async () => {
  const options = {
    seed: 'golden',
    shape: 'tiny',
    anchor: SYNTHETIC_ANCHOR,
  } as const;
  const plan = generateOrg(options);
  for (const table of [
    'rosterEntry',
    'rsvp',
    'attendance',
    'leave',
    'groupMembership',
    'positionHolder',
    'audition',
  ] as const) {
    expect(plan.rows[table].length, table).toBeGreaterThan(0);
  }
  const baseline = canonical(plan);

  const draws: number[] = [];
  const ids: string[] = [];
  const extra: GenerationStage = {
    name: 'aaa-extra',
    after: [],
    generate(ctx) {
      // With no dependencies, this stage sorts before even the org stage.
      expect(ctx.rows.org).toHaveLength(0);
      draws.push(ctx.rng.next(), ctx.rng.next());
      ids.push(ctx.newId(), ctx.newId());
    },
  };

  vi.resetModules();
  try {
    vi.doMock(import('./pipeline.ts'), async (importOriginal) => {
      const pipeline = await importOriginal();
      return {
        ...pipeline,
        GENERATION_STAGES: [extra, ...pipeline.GENERATION_STAGES],
      };
    });
    const { generateOrg: generateWithExtra } = await import('./generate.ts');
    const actual = generateWithExtra(options);
    expect(draws).toHaveLength(2);
    expect(ids).toHaveLength(2);
    expect(canonical(actual)).toBe(baseline);
  } finally {
    vi.doUnmock('./pipeline.ts');
    vi.resetModules();
  }
});

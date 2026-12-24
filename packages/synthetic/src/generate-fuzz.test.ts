// Split from generate.test.ts, so this long loop has a worker of its own.
import { Temporal } from '@tactus/clock';
import { expect, test } from 'vitest';
import { generateOrg } from './generate.ts';
import { PRESETS } from './shape.ts';
import { validateSyntheticOrg } from './validate.ts';

// The next season's cycles can't end before the cycle in progress does, or there'd be no
// `nextProduction` (a long running cycle late in its season).
// 1000 plans, each with its participation rows: more than the default timeout under load.
test(
  'a custom shape with long cycles and no gigs still has every handle',
  { timeout: 180_000 },
  () => {
    const shape = {
      ...PRESETS.tiny,
      gigs: 0,
      rehearsalsPerCycle: [3, 51] as [number, number],
      concertsPerCycle: [1, 3] as [number, number],
    };
    const start = Temporal.Instant.from('2027-01-01T00:00:00Z');
    for (let i = 0; i < 1000; i++) {
      const anchor = start.add({ hours: (i * 7919) % 18000 });
      const org = generateOrg({ seed: `f${String(i)}`, shape, anchor });
      expect(validateSyntheticOrg(org)).toEqual([]);
    }
  },
);

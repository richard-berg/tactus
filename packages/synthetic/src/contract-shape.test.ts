import { describe, expect, test } from 'vitest';
import { orgShapeSchema, PRESETS } from './shape.ts';

const tiny = PRESETS.tiny;

describe.each([
  { shares: [0.5, 0.499], accepted: true },
  { shares: [0.5, 0.501], accepted: true },
  { shares: [0.5, 0.498999], accepted: false },
  { shares: [0.5, 0.501001], accepted: false },
  { shares: [0.999], accepted: true },
  { shares: [0.4, 0.3, 0.299], accepted: true },
  { shares: [0.3, 0.299, 0.4], accepted: true },
  { shares: [0.7, 0.299], accepted: true },
  { shares: [0.5, 0.1, 0.401], accepted: true },
  { shares: [0.9989999, 1e-7], accepted: true },
  { shares: [0.9989999999999999], accepted: false },
  { shares: [1, 0.001, 1e-20], accepted: false },
  { shares: [1.001], accepted: false },
  { shares: [1, -0.001], accepted: false },
])('share tolerance for $shares', ({ shares, accepted }) => {
  test('roster mix', () => {
    const [yes = 0, partial = 0, maybe = 0, no = 0] = shares;
    const rosterMix = { yes, partial, maybe, no };
    expect(orgShapeSchema.safeParse({ ...tiny, rosterMix }).success).toBe(
      accepted,
    );
  });

  test('reliability tiers', () => {
    const reliabilityTiers = shares.map((share) => ({
      share,
      presentRate: 0.9,
    }));
    expect(
      orgShapeSchema.safeParse({ ...tiny, reliabilityTiers }).success,
    ).toBe(accepted);
  });

  test('leaf sections across parents', () => {
    const sections = shares.map((share, i) => ({
      name: `Parent ${String(i)}`,
      abbreviation: `P${String(i)}`,
      sections: [
        { name: `Leaf ${String(i)}`, abbreviation: `L${String(i)}`, share },
      ],
    }));
    expect(orgShapeSchema.safeParse({ ...tiny, sections }).success).toBe(
      accepted,
    );
  });
});

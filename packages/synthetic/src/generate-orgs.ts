import { z } from 'zod';
import { generateOrg, type GenerateOrgOptions } from './generate.ts';
import { PROFILE_KEYS } from './profiles.ts';
import { createRng, type Rng } from './random.ts';
import { orgShapeSchema, PRESETS, sumsToOne } from './shape.ts';
import { required } from './stages/context.ts';
import type { SyntheticOrg, SyntheticRows } from './types.ts';

const sizeMixSchema = z
  .array(
    z.strictObject({
      activeMembers: orgShapeSchema.shape.activeMembers,
      share: z.number().min(0).max(1),
    }),
  )
  .min(1)
  .refine((mix) => sumsToOne(mix.map((entry) => entry.share)), {
    error: 'the shares of a size mix must sum to 1',
  });

type SizeEntry = z.infer<typeof sizeMixSchema>[number];

export interface GenerateOrgsOptions extends Pick<
  GenerateOrgOptions,
  'seed' | 'anchor'
> {
  shape?: NonNullable<GenerateOrgOptions['shape']> | 'catalog';
  count: number;
  sizeMix?: readonly SizeEntry[];
  pastSeasons?: number;
  sharedPersonRate?: number;
}

export const LOAD_SET = {
  shape: 'reference',
  pastSeasons: 2,
  sizeMix: [
    { activeMembers: 30, share: 0.3 },
    { activeMembers: 60, share: 0.3 },
    { activeMembers: 100, share: 0.2 },
    { activeMembers: 200, share: 0.15 },
    { activeMembers: 400, share: 0.05 },
  ],
  sharedPersonRate: 0.05,
} satisfies Omit<GenerateOrgsOptions, 'seed' | 'count'>;

/**
 * Stratified sampling keeps short load runs representative. Each block
 * has its own seed and is independent of the requested stream length.
 * Twenty strata represent every LOAD_SET share exactly.
 */
function sizeBlock(rng: Rng, mix: readonly SizeEntry[]): number[] {
  const total = mix.reduce((sum, entry) => sum + entry.share, 0);
  const offset = rng.next() / 0x1_0000_0000;
  const sizes = Array.from({ length: 20 }, (_, index) => {
    let left = ((index + offset) / 20) * total;
    for (const entry of mix) {
      left -= entry.share;
      if (left < 0) return entry.activeMembers;
    }
    return required(mix.findLast((entry) => entry.share > 0)).activeMembers;
  });
  return rng.sample(sizes, sizes.length);
}

type OrgPerson = SyntheticRows['orgPerson'][number];

// Retain only the identity and shared profile, never the owning plan.
function donor(row: OrgPerson, personId: string) {
  return {
    personId,
    givenName: row.givenName,
    familyName: row.familyName,
    preferredName: row.preferredName,
    email: row.email,
    phone: row.phone,
    birthday: row.birthday,
  };
}

type Donor = ReturnType<typeof donor>;

interface SharingState {
  available: Donor[];
  remainder: number;
  capacity: number;
}

function sharePeople(
  plan: SyntheticOrg,
  state: SharingState,
  rate: number,
  rng: Rng,
): SyntheticOrg {
  const { rows } = plan;
  const linked = rows.orgPerson.flatMap((row) =>
    row.personId === null ? [] : [{ row, personId: row.personId }],
  );

  // Carry fractional allocations across orgs. Do not accumulate debt
  // for links that could not be supplied by an earlier owner.
  const exact = linked.length * rate + state.remainder;
  const target = Math.floor(exact);
  state.remainder = exact - target;
  const count = Math.min(target, state.available.length, linked.length);

  const replacements = new Map<string, Donor>();
  for (const { personId } of rng.sample(linked, count)) {
    replacements.set(personId, required(state.available.shift()));
  }

  // A donor can be borrowed once. Only locally owned people enter the
  // pool, after this org has finished selecting its external links.
  // Bound the retained profiles by the largest org encountered.
  state.capacity = Math.max(state.capacity, linked.length);
  const local = linked.filter(({ personId }) => !replacements.has(personId));
  const room = state.capacity - state.available.length;
  for (const { row, personId } of rng.sample(local, room)) {
    state.available.push(donor(row, personId));
  }

  if (replacements.size === 0) return plan;

  const externalPersonPlanIds: string[] = [];
  rows.orgPerson = rows.orgPerson.map((row) => {
    if (row.personId === null) return row;
    const replacement = replacements.get(row.personId);
    if (replacement === undefined) return row;
    externalPersonPlanIds.push(replacement.personId);
    return { ...row, ...replacement };
  });
  rows.person = rows.person.filter((row) => !replacements.has(row.id));

  return { ...plan, externalPersonPlanIds };
}

/** Plans exactly one org per advancement, with zero-based seed suffixes. */
export function* generateOrgs(
  options: GenerateOrgsOptions,
): Generator<SyntheticOrg, void, unknown> {
  const count = z.int().nonnegative().parse(options.count);
  const rate = z
    .number()
    .min(0)
    .max(1)
    .parse(options.sharedPersonRate ?? 0);
  const mix =
    options.sizeMix === undefined
      ? undefined
      : sizeMixSchema.parse(options.sizeMix);

  const given = options.shape ?? 'tiny';
  // The catalog preserves the cast of each organization, including four quartet parts
  // and separate accounts for children. Use a custom shape for arbitrary size mixes.
  if (typeof given === 'string' && given !== 'tiny' && given !== 'reference') {
    if (mix || options.pastSeasons !== undefined || rate !== 0) {
      throw new Error(
        'Named profiles require their own sizes, seasons and identities',
      );
    }
    for (let i = 0; i < count; i++) {
      yield generateOrg({
        seed: `${options.seed}/${String(i)}`,
        shape:
          given === 'catalog'
            ? required(PROFILE_KEYS[i % PROFILE_KEYS.length])
            : given,
        ...(options.anchor === undefined ? {} : { anchor: options.anchor }),
      });
    }
    return;
  }
  const base = typeof given === 'string' ? PRESETS[given] : given;
  const shape = orgShapeSchema.parse({
    ...base,
    pastSeasons: options.pastSeasons ?? base.pastSeasons,
  });

  const sharing: SharingState = {
    available: [],
    remainder: 0,
    capacity: 0,
  };
  const sizes = createRng(options.seed).fork('sizeMix');
  let block: number[] = [];

  for (let i = 0; i < count; i++) {
    const seed = `${options.seed}/${String(i)}`;
    if (mix !== undefined && block.length === 0) {
      block = sizeBlock(sizes.fork(String(i)), mix);
    }

    const plan = generateOrg({
      seed,
      shape:
        mix === undefined
          ? shape
          : { ...shape, activeMembers: required(block.pop()) },
      ...(options.anchor === undefined ? {} : { anchor: options.anchor }),
    });

    yield rate === 0
      ? plan
      : sharePeople(plan, sharing, rate, createRng(seed).fork('sharing'));
  }
}

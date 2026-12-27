import { Temporal, type Clock } from '@tactus/clock';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { SYNTHETIC_ANCHOR } from '../constants.ts';
import { PROFILE_KEYS } from '../profiles.ts';
import { LOAD_SET, type GenerateOrgsOptions } from '../generate-orgs.ts';

const positiveInteger = z
  .string()
  .regex(/^[1-9][0-9]*$/)
  .transform(Number)
  .pipe(z.int().positive());

const argumentsSchema = z.strictObject({
  orgs: positiveInteger,
  seed: z.string().min(1),
  preset: z
    .enum(['tiny', 'reference', 'load-set', 'catalog', ...PROFILE_KEYS])
    .default('tiny'),
  anchor: z.string().min(1).optional(),
  concurrency: positiveInteger.prefault('1'),
  dump: z.string().min(1).optional(),
});

export interface SeedOptions {
  seed: string;
  count: number;
  preset: z.infer<typeof argumentsSchema>['preset'];
  anchor: Temporal.Instant;
  concurrency: number;
  dump?: string;
}

export function parseSeedOptions(
  argv: readonly string[],
  clock: Clock,
): SeedOptions {
  const args = argv[0] === '--' ? argv.slice(1) : [...argv];

  const { values, tokens } = parseArgs({
    args,
    strict: true,
    allowPositionals: false,
    tokens: true,
    options: {
      orgs: { type: 'string' },
      seed: { type: 'string' },
      preset: { type: 'string' },
      anchor: { type: 'string' },
      concurrency: { type: 'string' },
      dump: { type: 'string' },
    },
  });

  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== 'option') {
      throw new Error('Unexpected seed argument');
    }
    if (seen.has(token.name)) {
      throw new Error('Duplicate seed option');
    }
    seen.add(token.name);
  }

  const options = argumentsSchema.parse(values);

  const anchor =
    options.anchor === undefined
      ? SYNTHETIC_ANCHOR
      : options.anchor === 'now'
        ? clock.now().toZonedDateTimeISO('UTC').startOfDay().toInstant()
        : Temporal.Instant.from(options.anchor);

  return {
    seed: options.seed,
    count: options.orgs,
    preset: options.preset,
    anchor,
    concurrency: options.concurrency,
    ...(options.dump === undefined ? {} : { dump: options.dump }),
  };
}

export function generationOptions(options: SeedOptions): GenerateOrgsOptions {
  const common = {
    seed: options.seed,
    count: options.count,
    anchor: options.anchor,
  };

  if (options.preset === 'load-set') {
    return { ...common, ...LOAD_SET };
  }

  if (options.preset !== 'tiny' && options.preset !== 'reference') {
    return { ...common, shape: options.preset };
  }

  // The CLI models shared accounts even for small orgs. Library defaults stay independent.
  return {
    ...common,
    shape: options.preset,
    sharedPersonRate: LOAD_SET.sharedPersonRate,
  };
}

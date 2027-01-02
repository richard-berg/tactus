// #386. Only the reviewed release controller supplies these inputs. A candidate
// artifact cannot attest to its own compatibility or retire another release.
import { z } from 'zod';

const digest = z.string().regex(/^sha256:(?!0{64}$)[0-9a-f]{64}$/);
const build = z.strictObject({
  release: z.string().regex(/^(?!0{40}$)[0-9a-f]{40}$/),
  digest,
});
const schema = z.strictObject({
  application: z.array(digest).min(1),
  worker: z.array(digest).min(1),
});
const binding = z.strictObject({
  environment: z.enum(['staging', 'production']),
  runId: z.string().regex(/^[1-9][0-9]*$/),
  attempt: z.string().regex(/^[1-9][0-9]*$/),
  target: build,
});
const evidence = binding.extend({
  // Ordered migration fingerprints include the worker schema baseline.
  before: schema,
  after: schema,
  previousStable: build,
  supported: z.array(build).min(1),
  verified: z.array(build).min(1),
  retirements: z.array(
    z.strictObject({ ...build.shape, review: z.int().positive() }),
  ),
  rehearsal: z.strictObject({
    from: schema,
    to: schema,
    migrator: build.nullable(),
    passed: z.array(build).min(1),
  }),
});

type Build = z.infer<typeof build>;
type Schema = z.infer<typeof schema>;
function same(a: Build, b: Build) {
  return a.release === b.release && a.digest === b.digest;
}
function contains(list: Build[], item: Build) {
  return list.some((candidate) => same(candidate, item));
}
function prefix(a: string[], b: string[]) {
  return a.length <= b.length && a.every((entry, i) => b[i] === entry);
}

function extendsSchema(before: Schema, after: Schema) {
  return (
    prefix(before.application, after.application) &&
    prefix(before.worker, after.worker)
  );
}
function sameSchema(a: Schema, b: Schema) {
  return (
    a.application.length === b.application.length &&
    a.worker.length === b.worker.length &&
    extendsSchema(a, b)
  );
}

/** Check a direct release, promotion or image-only rollback. The observed
 * journal is read independently at the gate, under the environment lock. */
export function checkCompatibility(
  phase: 'target' | 'promote' | 'rollback',
  expected: z.input<typeof binding>,
  record: unknown,
  observed: unknown,
) {
  const input = evidence.safeParse(record);
  const live = schema.safeParse(observed);
  const job = binding.safeParse(expected);
  if (input.success && live.success && job.success) {
    const {
      environment,
      runId,
      attempt,
      target,
      previousStable,
      supported,
      verified,
      retirements,
      rehearsal,
      before,
      after,
    } = input.data;
    const actual = phase === 'target' ? before : after;
    const required = [
      target,
      previousStable,
      ...supported.filter((item) => !contains(retirements, item)),
    ];
    if (
      environment === job.data.environment &&
      runId === job.data.runId &&
      attempt === job.data.attempt &&
      same(target, job.data.target) &&
      extendsSchema(before, after) &&
      sameSchema(actual, live.data) &&
      contains(supported, previousStable) &&
      !contains(retirements, previousStable) &&
      !contains(retirements, target) &&
      retirements.every((item) => contains(supported, item)) &&
      sameSchema(before, rehearsal.from) &&
      sameSchema(after, rehearsal.to) &&
      (phase === 'rollback'
        ? rehearsal.migrator === null
        : rehearsal.migrator !== null && same(rehearsal.migrator, target)) &&
      required.every(
        (item) => contains(verified, item) && contains(rehearsal.passed, item),
      ) &&
      (phase !== 'rollback' ||
        (sameSchema(before, after) && retirements.length === 0))
    )
      return;
  }
  throw new Error('Release compatibility unverified.');
}

// Offline rollback preflight only. The protected caller verifies approvals,
// provenance, actual service identity and traffic separately.
if (import.meta.main) {
  try {
    const env = process.env;
    checkCompatibility(
      'rollback',
      binding.parse({
        environment: env.GITHUB_JOB,
        runId: env.GITHUB_RUN_ID,
        attempt: env.GITHUB_RUN_ATTEMPT,
        target: { release: env.ROLLBACK_SOURCE, digest: env.ROLLBACK_DIGEST },
      }),
      JSON.parse(env.COMPATIBILITY_RECORD ?? 'null'),
      JSON.parse(env.OBSERVED_SCHEMA ?? 'null'),
    );
  } catch {
    console.error('Release compatibility unverified.');
    process.exitCode = 1;
  }
}

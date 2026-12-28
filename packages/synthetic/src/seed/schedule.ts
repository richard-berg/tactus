import { CommandRejected } from '@tactus/commands';
import type { SeededOrg, SyntheticOrg } from '../types.ts';

interface Pending {
  index: number;
  plan: SyntheticOrg;
  dependencies: Map<string, number>;
}

function invalidPlan(): never {
  throw new CommandRejected('invalid_plan', { status: 422 });
}

/**
 * Only locally created people establish ownership. A consumer never becomes
 * the owner of an imported person. Keep at most k running and k waiting plans.
 */
export async function scheduleOrgs<T extends Pick<SeededOrg, 'planToActual'>>(
  orgs: Iterable<SyntheticOrg>,
  concurrency: number,
  execute: (
    plan: SyntheticOrg,
    external: ReadonlyMap<string, string>,
  ) => Promise<T>,
): Promise<T[]> {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
    throw new RangeError('concurrency must be a positive safe integer');
  }

  const owners = new Map<string, number>();
  const borrowed = new Set<string>();
  const sharable = new Set<number>();
  const results: T[] = [];
  const waiting: Pending[] = [];
  let nextIndex = 0;
  let running = 0;
  let failure: { cause: unknown } | undefined;
  let wake: (() => void) | undefined;

  function changed(): Promise<void> {
    return new Promise<void>((resolve) => {
      wake = resolve;
    });
  }

  function checkFailure(): void {
    if (failure) throw failure.cause;
  }

  async function run(
    job: Pending,
    external: ReadonlyMap<string, string>,
  ): Promise<void> {
    running++;
    try {
      results[job.index] = await execute(job.plan, external);
    } catch (cause) {
      failure ??= { cause };
    } finally {
      running--;
      wake?.();
      wake = undefined;
    }
  }

  function dispatch(): void {
    checkFailure();
    while (running < concurrency) {
      const ready = waiting.findIndex((job) =>
        [...job.dependencies.values()].every(
          (owner) => results[owner] !== undefined,
        ),
      );
      if (ready < 0) return;

      const [job] = waiting.splice(ready, 1);
      if (!job) invalidPlan();

      const external = new Map<string, string>();
      for (const [id, owner] of job.dependencies) {
        const actual = results[owner]?.planToActual.get(id);
        if (actual === undefined) invalidPlan();
        external.set(id, actual);
      }

      void run(job, external);
      checkFailure();
    }
  }

  try {
    for (const input of orgs) {
      checkFailure();
      // Capture all fields that establish ownership, eligibility or a link
      // before the producer can resume. Temporal values are immutable.
      const plan: SyntheticOrg = {
        ...input,
        handles: { ...input.handles },
        ...(input.externalPersonPlanIds === undefined
          ? {}
          : { externalPersonPlanIds: [...input.externalPersonPlanIds] }),
        rows: {
          ...input.rows,
          org: input.rows.org.map((row) => ({ ...row })),
          person: input.rows.person.map((row) => ({ ...row })),
          orgPerson: input.rows.orgPerson.map((row) => ({ ...row })),
        },
      };
      const index = nextIndex++;
      const org = plan.rows.org[0];
      // Existing single-org tests may create live or custom-slug fixtures.
      // Only synthetic evaluation fixtures can share a person across tenants.
      if (
        plan.status === 'evaluation' &&
        plan.rows.org.length === 1 &&
        org?.status === 'evaluation' &&
        org.id === plan.orgId &&
        org.slug.startsWith('synthetic-')
      ) {
        sharable.add(index);
      }
      const dependencies = new Map<string, number>();

      for (const id of plan.externalPersonPlanIds ?? []) {
        const owner = owners.get(id);
        if (
          owner === undefined ||
          !sharable.has(owner) ||
          !sharable.has(index) ||
          borrowed.has(id)
        )
          invalidPlan();
        borrowed.add(id);
        dependencies.set(id, owner);
      }

      for (const { id } of plan.rows.person) {
        if (owners.has(id)) invalidPlan();
        owners.set(id, index);
      }

      waiting.push({ index, plan, dependencies });
      dispatch();

      while (running >= concurrency || waiting.length >= concurrency) {
        if (running === 0) invalidPlan();
        await changed();
        dispatch();
      }
    }

    while (running > 0 || waiting.length > 0) {
      dispatch();
      if (running === 0) invalidPlan();
      await changed();
      checkFailure();
    }

    return results;
  } finally {
    // Includes iterator failures, validation failures and rejected commands.
    // Never return control while another operation still holds the pool.
    while (running > 0) await changed();
  }
}

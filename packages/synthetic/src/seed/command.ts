import {
  CommandForbidden,
  CommandRejected,
  defineCommand,
  type CommandDefinition,
} from '@tactus/commands';
import { schema } from '@tactus/db';
import { Temporal } from '@tactus/clock';
import { eq, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { SEED_STEPS } from '../pipeline.ts';
import { SYNTHETIC_TABLE_KEYS, type SyntheticOrg } from '../types.ts';
import { validateSyntheticOrg } from '../validate.ts';
import { IdMap } from './ids.ts';
import type { Pool } from 'pg';
import type { SeededOrg } from '../types.ts';
import { seedOne } from './seed.ts';
import { scheduleOrgs } from './schedule.ts';
import { checkDatabase, SeedRefused } from '../bin/guard.ts';

/** The last order that runs before the org exists. */
const LAST_PLATFORM_ORDER = 20;

/** The plan's outline only: the validation rules check its rows. */
const Outline = z.object({
  orgId: z.uuid(),
  anchor: z.instanceof(Temporal.Instant),
  status: z.enum(['evaluation', 'live']),
  externalPersonPlanIds: z.array(z.uuid()).optional(),
  rows: z.object(
    Object.fromEntries(
      SYNTHETIC_TABLE_KEYS.map((key) => [key, z.array(z.looseObject({}))]),
    ),
  ),
  handles: z.looseObject({}),
});
const Plan = z.custom<SyntheticOrg>(
  (value) => Outline.safeParse(value).success,
);

/**
 * Seeds one planned org, running `SEED_STEPS` in one transaction. Only the `system` actor with
 * purpose `seed.synthetic` may run it, and it isn't in the product's `commands` registry, so no
 * route or job can reach it. It refuses an existing org ID or slug (`org_exists`) and a plan that
 * fails validation (`invalid_plan`).
 */
type SeedCommand = CommandDefinition<
  'synthetic.seed_org',
  SyntheticOrg,
  { planToActual: Record<string, string> }
>;

function commandFor(
  external: ReadonlyMap<string, string>,
  guarded = false,
  writers?: Set<string>,
): SeedCommand {
  return defineCommand({
    type: 'synthetic.seed_org',
    scope: 'platform',
    input: Plan,
    system: ['seed.synthetic'],
    authorize: () => Promise.reject(new CommandForbidden()),
    async handler(tx, ctx, plan) {
      const slug = plan.rows.org[0]?.slug;
      if (guarded) {
        if (
          !slug?.startsWith('synthetic-') ||
          plan.status === 'live' ||
          plan.rows.org[0]?.status !== 'evaluation'
        )
          throw new SeedRefused();
        await checkDatabase(tx, true);
        if (writers) {
          const row = (
            await tx.execute(sql`select pg_current_xact_id()::xid::text as id`)
          ).rows[0];
          writers.add(
            z.object({ id: z.string().regex(/^\d+$/) }).parse(row).id,
          );
        }
      }
      const [existing] = await tx
        .select({ id: schema.org.id })
        .from(schema.org)
        .where(
          or(
            eq(schema.org.id, plan.orgId),
            slug === undefined ? undefined : eq(schema.org.slug, slug),
          ),
        )
        .limit(1);

      if (existing) {
        throw new CommandRejected('org_exists', { status: 409 });
      }

      const problems = validateSyntheticOrg(plan);
      if (problems.length > 0) {
        throw new CommandRejected('invalid_plan', {
          status: 422,
          problemDetails: { problems },
        });
      }

      const ids = new IdMap();
      const declared = plan.externalPersonPlanIds ?? [];
      if (declared.length !== external.size) {
        throw new CommandRejected('invalid_plan', { status: 422 });
      }
      for (const id of declared) {
        const actual = external.get(id);
        if (actual === undefined) {
          throw new CommandRejected('invalid_plan', { status: 422 });
        }
        ids.set(id, actual);
      }

      const steps = [...SEED_STEPS].sort((a, b) => a.order - b.order);
      for (const step of steps.filter((s) => s.order <= LAST_PLATFORM_ORDER)) {
        await step.run(tx, ctx, plan, ids);
      }
      await tx.forOrg(ids.get(plan.orgId), async (inOrg, orgCtx) => {
        for (const step of steps.filter((s) => s.order > LAST_PLATFORM_ORDER)) {
          await step.run(inOrg, orgCtx, plan, ids);
        }
      });
      // Recheck for newly committed orgs before completing this transaction.
      if (guarded) await checkDatabase(tx);
      return { planToActual: Object.fromEntries(ids.entries()) };
    },
  });
}

// Direct command callers cannot supply resolved external identities.
export const seedOrgCommand = commandFor(new Map());

/** Seed one transaction per org, returning committed results in input order. */
export async function seedSyntheticOrgs(
  pool: Pool,
  orgs: Iterable<SyntheticOrg>,
  options: { concurrency?: number } = {},
): Promise<SeededOrg[]> {
  return scheduleOrgs(orgs, options.concurrency ?? 1, (plan, external) =>
    seedOne(pool, plan, commandFor(external)),
  );
}

/** Internal CLI path. The guard and the writes share a command transaction. */
export async function seedGuarded(
  pool: Pool,
  orgs: Iterable<SyntheticOrg>,
  concurrency: number,
  writers?: Set<string>,
) {
  // A load set has thousands of rows per tenant. Keep only the person
  // translations needed by later borrowers, summary counts and dump IDs.
  return scheduleOrgs(orgs, concurrency, async (plan, external) => {
    const seeded = await seedOne(
      pool,
      plan,
      commandFor(external, true, writers),
    );
    const planToActual = new Map<string, string>();
    for (const { id } of plan.rows.person) {
      const actual = seeded.planToActual.get(id);
      if (actual === undefined) throw new Error('Missing synthetic person');
      planToActual.set(id, actual);
    }
    return {
      orgId: seeded.orgId,
      planToActual,
      members: seeded.rows.orgPerson.length,
      events: seeded.rows.event.length,
    };
  });
}

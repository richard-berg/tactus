import { isInExpressionGroup } from '@tactus/audience';
import { FixedClock } from '@tactus/clock';
import { closeFact, schema, type Actor } from '@tactus/db';
import type { Capability } from '@tactus/domain';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_GROUPS,
  ORG_A_PEOPLE,
  ORG_B,
  ORG_B_EVENTS,
  PERSON_LINKED,
  PERSON_UNLINKED,
  seedTaxonomy,
  SYNTHETIC_NOW,
  SYNTHETIC_OPERATOR,
} from '@tactus/test-db/fixtures';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect } from 'vitest';
import { z } from 'zod';
import {
  defineCommand,
  operatorOr,
  runCommand,
  type Target,
} from '../index.ts';
import { systemActor } from '../system.ts';
import { context, CountingClock } from '../testing/fixtures.ts';

const linked = { kind: 'person', id: PERSON_LINKED } as const;
const operator = { kind: 'person', id: SYNTHETIC_OPERATOR } as const;
const at = new FixedClock(SYNTHETIC_NOW).now();
const orgPersonId = ORG_A_PEOPLE[0]?.id ?? '';
const foreignEvent = {
  kind: 'event',
  eventId: ORG_B_EVENTS.winter.concert,
} as const;

function probe(
  capability: Capability,
  target?: Target,
  system: readonly string[] = [],
) {
  return defineCommand({
    type: 'synthetic.permission',
    scope: 'org',
    input: z.object({}),
    system,
    authorize: operatorOr(capability, target),
    handler() {
      return Promise.resolve('allowed');
    },
  });
}

async function seeded(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  await seedTaxonomy(migrator);
  const pool = freshDb.appPool();
  const run = (
    actor: Actor,
    command: ReturnType<typeof probe>,
    orgId = ORG_A,
  ) => runCommand(pool, context({ actor, orgId }), command, {});
  return { migrator, pool, run };
}

dbTest(
  'operatorOr admits an unlinked platform operator first and checks visibility for the current org admin',
  async ({ freshDb }) => {
    const { run } = await seeded(freshDb);
    await expect(run(operator, probe('admin:write'))).resolves.toBe('allowed');
    await expect(run(linked, probe('admin:write'))).resolves.toBe('allowed');
    await expect(
      run(linked, probe('admin:write', foreignEvent)),
    ).rejects.toMatchObject({ code: 'not_found' });
    await expect(
      run({ kind: 'person', id: PERSON_UNLINKED }, probe('people:read')),
    ).rejects.toMatchObject({ code: 'forbidden' });
  },
);

dbTest(
  'operatorOr uses HandlerContext.now and the current tenant link for a member with an ended admin assignment',
  async ({ freshDb }) => {
    const { migrator, pool, run } = await seeded(freshDb);
    await asTenant(migrator, ORG_A, async () => {
      const db = drizzle({ client: migrator });
      for (const role of ['org_admin', 'section_leader']) {
        await closeFact(db, schema.roleAssignment, {
          key: { orgId: ORG_A, orgPersonId, role },
          at,
        });
      }
    });
    const clock = new CountingClock(at.subtract({ microseconds: 1 }));
    await expect(
      runCommand(
        pool,
        context({ orgId: ORG_A, actor: linked, clock }),
        probe('admin:write'),
        {},
      ),
    ).resolves.toBe('allowed');
    expect(clock.reads).toBe(1);
    await expect(run(linked, probe('people:read'))).resolves.toBe('allowed');
    await expect(run(linked, probe('admin:write'))).rejects.toMatchObject({
      code: 'forbidden',
    });
    await expect(run(linked, probe('admin:write'), ORG_B)).resolves.toBe(
      'allowed',
    );
  },
);

dbTest(
  'operatorOr resolves a live expression through the CommandTx and keeps tenant mismatch checks',
  async ({ freshDb }) => {
    const { migrator, pool, run } = await seeded(freshDb);
    const groupId = ORG_A_GROUPS.expression;
    const inside = ORG_A_PEOPLE[1]?.id ?? '';
    const outside = ORG_A_PEOPLE[2]?.id ?? '';
    await asTenant(migrator, ORG_A, async () => {
      const db = drizzle({ client: migrator });
      await closeFact(db, schema.roleAssignment, {
        key: { orgId: ORG_A, orgPersonId, role: 'org_admin' },
        at,
      });
      const group = schema.personGroup;
      await db
        .update(group)
        .set({
          expression: { version: 1, root: { kind: 'people', ids: [inside] } },
        })
        .where(and(eq(group.orgId, ORG_A), eq(group.id, groupId)));
      await db.insert(schema.roleAssignment).values({
        orgId: ORG_A,
        orgPersonId,
        role: 'section_leader',
        scopeGroupId: groupId,
        id: '01920000-0000-7000-8000-000000007f05',
        validDuring: { from: at, to: null },
      });
    });
    const edit = (id: string) =>
      probe('attendance:write', { kind: 'person', orgPersonId: id });
    await expect(run(linked, edit(inside))).resolves.toBe('allowed');
    await expect(run(linked, edit(outside))).rejects.toMatchObject({
      code: 'forbidden',
    });
    const mismatch = defineCommand({
      type: 'synthetic.mismatch',
      scope: 'org',
      input: z.object({}),
      authorize: operatorOr('people:read'),
      handler(tx, ctx) {
        return isInExpressionGroup(tx, {
          orgId: ORG_B,
          groupId,
          orgPersonId: inside,
          at: ctx.now,
        });
      },
    });
    await expect(
      runCommand(pool, context({ actor: linked, orgId: ORG_A }), mismatch, {}),
    ).rejects.toMatchObject({ code: 'tenantMismatch' });
  },
);

dbTest(
  'non-person actors are denied even with a platform operator ID',
  async ({ freshDb }) => {
    const { run } = await seeded(freshDb);
    for (const actor of [
      { kind: 'anonymous' },
      { kind: 'service_account', id: SYNTHETIC_OPERATOR },
      { kind: 'credential', id: SYNTHETIC_OPERATOR },
    ] as const) {
      await expect(run(actor, probe('people:read'))).rejects.toMatchObject({
        code: 'forbidden',
      });
    }
  },
);

dbTest(
  'only runCommand system-purpose opt-ins bypass operatorOr',
  async ({ freshDb }) => {
    const { run, pool } = await seeded(freshDb);
    const seed = systemActor('seed.synthetic');
    const allowed = probe('admin:write', undefined, ['seed.synthetic']);
    await expect(run(seed, allowed)).resolves.toBe('allowed');
    await expect(
      run(systemActor('import.commit'), allowed),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(run(seed, probe('admin:write'))).rejects.toMatchObject({
      code: 'forbidden',
    });
    const direct = defineCommand({
      type: 'synthetic.direct',
      scope: 'org',
      input: z.object({}),
      system: ['seed.synthetic'],
      authorize: operatorOr('admin:write'),
      async handler(tx, ctx) {
        await operatorOr('admin:write')(tx, ctx);
      },
    });
    await expect(
      runCommand(pool, context({ orgId: ORG_A, actor: seed }), direct, {}),
    ).rejects.toMatchObject({ code: 'forbidden' });
  },
);

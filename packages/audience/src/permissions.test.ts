import { FixedClock } from '@tactus/clock';
import { schema } from '@tactus/db';
import type { AudienceExpression } from '@tactus/domain';
import { dbTest } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_GROUPS,
  ORG_A_PEOPLE,
  ORG_B,
  ORG_B_PEOPLE,
  seedTaxonomy,
  SYNTHETIC_NOW,
} from '@tactus/test-db/fixtures';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect, vi } from 'vitest';
import { isAudienceMember, isInExpressionGroup } from './index.ts';

const at = new FixedClock(SYNTHETIC_NOW).now();
const groupId = ORG_A_GROUPS.expression;
const expression: AudienceExpression = {
  version: 1,
  root: { kind: 'inGroup', group: ORG_A_GROUPS.sopranos },
};

dbTest(
  'raw and Drizzle singleton and expression checks agree and bind their values',
  async ({ freshDb }) => {
    const migrator = await freshDb.migrator();
    await seedTaxonomy(migrator);
    const group = schema.personGroup;
    await asTenant(migrator, ORG_A, () =>
      drizzle({ client: migrator })
        .update(group)
        .set({ expression })
        .where(and(eq(group.orgId, ORG_A), eq(group.id, groupId))),
    );
    const app = await freshDb.app();
    const statements: string[] = [];
    const db = drizzle({
      client: app,
      logger: {
        logQuery(query) {
          statements.push(query);
        },
      },
    });
    await asTenant(app, ORG_A, async () => {
      for (const client of [app, db]) {
        for (const [orgPersonId, member] of [
          [ORG_A_PEOPLE[0]?.id ?? '', true],
          [ORG_A_PEOPLE[1]?.id ?? '', false],
          [ORG_B_PEOPLE[0]?.id ?? '', false],
        ] as const) {
          expect(
            await isAudienceMember(client, expression, {
              orgId: ORG_A,
              now: at,
              orgPersonId,
            }),
          ).toBe(member);
          expect(
            await isInExpressionGroup(client, {
              orgId: ORG_A,
              groupId,
              orgPersonId,
              at,
            }),
          ).toBe(member);
        }
        expect(
          await isInExpressionGroup(client, {
            orgId: ORG_A,
            groupId: ORG_A_GROUPS.sopranos,
            orgPersonId: ORG_A_PEOPLE[0]?.id ?? '',
            at,
          }),
        ).toBe(false);
      }
    });
    expect(statements.some((query) => query.includes('group_membership'))).toBe(
      true,
    );
    for (const sql of statements) {
      expect(sql).not.toContain(ORG_A);
      expect(sql).not.toContain(groupId);
      expect(sql).not.toContain(ORG_A_PEOPLE[0]?.id ?? '');
      expect(sql).not.toMatch(/audience_member/i);
    }
  },
);

dbTest(
  'invariant 2: both live helpers reject a tenant mismatch before looking up data on either interface',
  async ({ freshDb }) => {
    const app = await freshDb.app();
    await asTenant(app, ORG_A, async () => {
      const calls = vi.spyOn(app, 'query');
      try {
        const orgPersonId = ORG_B_PEOPLE[0]?.id ?? '';
        for (const client of [app, drizzle({ client: app })]) {
          calls.mockClear();
          await expect(
            isAudienceMember(client, expression, {
              orgId: ORG_B,
              orgPersonId,
              now: at,
            }),
          ).rejects.toMatchObject({ code: 'tenantMismatch' });
          expect(calls).toHaveBeenCalledTimes(1);
          calls.mockClear();
          await expect(
            isInExpressionGroup(client, {
              orgId: ORG_B,
              orgPersonId,
              groupId,
              at,
            }),
          ).rejects.toMatchObject({ code: 'tenantMismatch' });
          expect(calls).toHaveBeenCalledTimes(1);
        }
      } finally {
        calls.mockRestore();
      }
    });
  },
);

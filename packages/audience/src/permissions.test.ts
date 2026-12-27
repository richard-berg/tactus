import { FixedClock } from '@tactus/clock';
import { schema, SESSION_SETTINGS } from '@tactus/db';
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
import { and, eq, getTableName, is } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { PgTable } from 'drizzle-orm/pg-core';
import { expect, vi } from 'vitest';
import { isAudienceMember, isInExpressionGroup } from './index.ts';

const at = new FixedClock(SYNTHETIC_NOW).now();
const groupId = ORG_A_GROUPS.expression;
const expression: AudienceExpression = {
  version: 1,
  root: { kind: 'inGroup', group: ORG_A_GROUPS.sopranos },
};

// Observe the pg boundary for both clients, including pg-proxy's query config
// and node-postgres's separate parameter array.
function statement([query, params]: readonly unknown[]) {
  if (typeof query === 'string') return { text: query, params };
  if (
    query &&
    typeof query === 'object' &&
    'text' in query &&
    typeof query.text === 'string'
  ) {
    return {
      text: query.text,
      params: 'values' in query ? query.values : params,
    };
  }
  throw new Error('Unrecognized query');
}

function expectLiveQuery(
  calls: readonly (readonly unknown[])[],
  ...ids: string[]
) {
  const queries = calls.map(statement);
  const bindings: unknown[] = [];
  for (const { text, params } of queries) {
    expect(text).not.toMatch(/audience_member/i);
    for (const id of ids) expect(text).not.toContain(id);
    if (Array.isArray(params) && params.length) {
      expect(text).toMatch(/\$\d+/);
      const values: readonly unknown[] = params;
      bindings.push(...values.flat());
    }
  }
  expect(bindings).toEqual(expect.arrayContaining(ids));
  expect(queries.some(({ text }) => text.includes('group_membership'))).toBe(
    true,
  );
}

function expectTenantOnly(calls: readonly (readonly unknown[])[]) {
  const queries = calls.map(statement);
  expect(queries.some(({ text }) => /\bcurrent_setting\s*\(/i.test(text))).toBe(
    true,
  );
  expect(queries.flatMap(({ params }) => params)).toContain(
    SESSION_SETTINGS.orgId,
  );
  // Detect tenant reads even if joined to (or nested in) the setting lookup.
  for (const { text } of queries) {
    for (const table of Object.values(schema)) {
      if (is(table, PgTable)) {
        expect(text).not.toMatch(
          new RegExp(`\\b${getTableName(table)}\\b`, 'i'),
        );
      }
    }
  }
}

dbTest(
  'invariant 9: both interfaces bind tenant, group and person IDs for live singleton and expression queries',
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
    await asTenant(app, ORG_A, async () => {
      const calls = vi.spyOn(app, 'query');
      try {
        for (const client of [app, drizzle({ client: app })]) {
          for (const [orgPersonId, member] of [
            [ORG_A_PEOPLE[0]?.id ?? '', true],
            [ORG_A_PEOPLE[1]?.id ?? '', false],
            [ORG_B_PEOPLE[0]?.id ?? '', false],
          ] as const) {
            calls.mockClear();
            expect(
              await isAudienceMember(client, expression, {
                orgId: ORG_A,
                now: at,
                orgPersonId,
              }),
            ).toBe(member);
            expectLiveQuery(
              calls.mock.calls,
              ORG_A,
              orgPersonId,
              ORG_A_GROUPS.sopranos,
            );

            calls.mockClear();
            expect(
              await isInExpressionGroup(client, {
                orgId: ORG_A,
                groupId,
                orgPersonId,
                at,
              }),
            ).toBe(member);
            expectLiveQuery(
              calls.mock.calls,
              ORG_A,
              groupId,
              orgPersonId,
              ORG_A_GROUPS.sopranos,
            );
          }
          calls.mockClear();
          expect(
            await isInExpressionGroup(client, {
              orgId: ORG_A,
              groupId: ORG_A_GROUPS.sopranos,
              orgPersonId: ORG_A_PEOPLE[0]?.id ?? '',
              at,
            }),
          ).toBe(false);
          for (const { text } of calls.mock.calls.map(statement))
            expect(text).not.toMatch(/audience_member/i);
        }
      } finally {
        calls.mockRestore();
      }
    });
  },
);

dbTest(
  'invariant 2: UUID case is immaterial on either interface, but a different tenant is refused',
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
    const orgPersonId = ORG_A_PEOPLE[0]?.id ?? '';
    for (const tenant of [ORG_A, ORG_A.toUpperCase()]) {
      await asTenant(app, tenant, async () => {
        for (const client of [app, drizzle({ client: app })]) {
          const contains = (orgId: string) =>
            isInExpressionGroup(client, {
              orgId,
              groupId: groupId.toUpperCase(),
              orgPersonId,
              at,
            });
          expect(await contains(ORG_A)).toBe(true);
          expect(await contains(ORG_A.toUpperCase())).toBe(true);
          await expect(contains(ORG_B.toUpperCase())).rejects.toMatchObject({
            code: 'tenantMismatch',
          });
        }
      });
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
          expectTenantOnly(calls.mock.calls);
          calls.mockClear();
          await expect(
            isInExpressionGroup(client, {
              orgId: ORG_B,
              orgPersonId,
              groupId,
              at,
            }),
          ).rejects.toMatchObject({ code: 'tenantMismatch' });
          expectTenantOnly(calls.mock.calls);
        }
      } finally {
        calls.mockRestore();
      }
    });
  },
);

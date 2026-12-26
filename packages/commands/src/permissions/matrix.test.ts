import { FixedClock } from '@tactus/clock';
import { closeFact, schema } from '@tactus/db';
import type { Access, Area, Capability, OrgRole } from '@tactus/domain';
import { dbTest } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_EVENTS,
  ORG_A_GROUPS,
  ORG_A_PEOPLE,
  ORG_A_PRODUCTIONS,
  seedTaxonomy,
  SYNTHETIC_NOW,
} from '@tactus/test-db/fixtures';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect } from 'vitest';
import { createPermissions, defaultResolver, type Target } from '../index.ts';

// Independent oracle. No catalog values, grants or scope helpers from production.
const areas = [
  'people',
  'schedule',
  'attendance',
  'rosters',
  'auditions',
  'music',
  'mail',
  'comms',
  'production_ops',
  'admin',
] as const satisfies readonly Area[];
const accesses = [
  ['read', 'R'],
  ['write', 'W'],
  ['read_sensitive', 'S'],
] as const satisfies readonly [Access, string][];
const expected: Record<OrgRole, readonly string[]> = {
  org_admin: [
    'RWS',
    'RWS',
    'RWS',
    'RWS',
    'RWS',
    'RWS',
    'RWS',
    'RWS',
    'RWS',
    'RWS',
  ],
  member: ['R', 'R', '', '', '', 'R', '', '', '', ''],
  section_leader: ['R', 'R', 'RWS', 'R', '', '', '', '', '', ''],
  production_manager: ['R', 'RW', 'R', 'RW', '', 'R', '', 'W', 'RW', ''],
  librarian: ['R', 'R', '', '', '', 'RW', '', '', '', ''],
  membership_coordinator: ['RW', 'R', 'R', 'R', 'RWS', '', '', '', '', ''],
};

const targets: Target[] = [
  { kind: 'org' },
  { kind: 'person', orgPersonId: ORG_A_PEOPLE[0]?.id ?? '' }, // in Sopranos
  { kind: 'person', orgPersonId: ORG_A_PEOPLE[1]?.id ?? '' },
  { kind: 'production', productionId: ORG_A_PRODUCTIONS.winter },
  { kind: 'production', productionId: ORG_A_PRODUCTIONS.spring },
  { kind: 'event', eventId: ORG_A_EVENTS.winter.concert },
  { kind: 'event', eventId: ORG_A_EVENTS.spring.concert },
  { kind: 'event', eventId: ORG_A_EVENTS.social },
];

// Per target above, in order. "full" means exactly the grants in that role's row.
const all = [
  'full',
  'full',
  'full',
  'full',
  'full',
  'full',
  'full',
  'full',
] as const;
const group = [
  'read',
  'full',
  'none',
  'read',
  'read',
  'read',
  'read',
  'read',
] as const;
const winter = [
  'none',
  'none',
  'none',
  'full',
  'none',
  'full',
  'none',
  'none',
] as const;
const cases = [
  ['org_admin', 'org', all],
  ['member', 'org', all],
  ['section_leader', 'org', all],
  ['section_leader', 'group', group],
  ['production_manager', 'winter', winter],
  ['librarian', 'org', all],
  ['librarian', 'group', group],
  ['membership_coordinator', 'org', all],
  ['membership_coordinator', 'group', group],
] as const;

for (const [role, scope, modes] of cases) {
  dbTest(
    `invariant 52: ${role} (${scope}) across 30 capabilities and eight targets`,
    async ({ freshDb }) => {
      const migrator = await freshDb.migrator();
      await seedTaxonomy(migrator);
      const at = new FixedClock(SYNTHETIC_NOW).now();
      const orgPersonId = ORG_A_PEOPLE[3]?.id ?? '';
      // This person starts with just member. Test each role in isolation.
      if (role !== 'member') {
        await asTenant(migrator, ORG_A, async () => {
          const db = drizzle({ client: migrator });
          await closeFact(db, schema.roleAssignment, {
            key: { orgId: ORG_A, orgPersonId, role: 'member' },
            at,
          });
          await db.insert(schema.roleAssignment).values({
            orgId: ORG_A,
            orgPersonId,
            id: '01920000-0000-7000-8000-000000007f02',
            role,
            scopeGroupId: scope === 'group' ? ORG_A_GROUPS.sopranos : null,
            productionId: scope === 'winter' ? ORG_A_PRODUCTIONS.winter : null,
            validDuring: { from: at, to: null },
          });
        });
      }
      const app = await freshDb.app();
      await asTenant(app, ORG_A, async () => {
        const checker = createPermissions(drizzle({ client: app }), {
          orgPersonId,
          at,
          resolver: defaultResolver,
        });
        const org = new Set<Capability>();
        expect(expected[role]).toHaveLength(10);
        expect(targets).toHaveLength(8);
        expect(modes).toHaveLength(targets.length);
        for (const [i, target] of targets.entries()) {
          const mode = modes[i];
          for (const [j, area] of areas.entries()) {
            for (const [access, letter] of accesses) {
              const capability: Capability = `${area}:${access}`;
              const allowed =
                (mode === 'full' || (mode === 'read' && letter === 'R')) &&
                expected[role][j]?.includes(letter) === true;
              expect(
                await checker.can(capability, target),
                `target ${String(i)} ${capability}`,
              ).toBe(allowed);
              if (target.kind === 'org' && allowed) org.add(capability);
            }
          }
        }
        expect(await checker.orgCapabilities()).toEqual(org);
      });
    },
  );
}

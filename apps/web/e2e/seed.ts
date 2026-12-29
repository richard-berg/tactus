import { DEFAULT_POLICY_BINDINGS, POLICY_KINDS } from '@tactus/domain';
import {
  ORG_A,
  ORG_B,
  SYNTHETIC_NOW,
  SYNTHETIC_ORGS,
  SYNTHETIC_ORG_SETTINGS,
} from '@tactus/test-db/fixtures';
import { withTestMigrator } from '@tactus/test-db/stack';

export const OPERATOR = 'operator@example.test';
export const MEMBER = 'member@synthetic-alpha.example.test';
export const NOBODY = 'nobody@example.test';

const operator = {
  id: '01920000-0000-7000-8000-000000000143',
  givenName: 'Synthetic',
  familyName: 'Operator',
  loginEmail: OPERATOR,
  hideDeclinedEvents: false,
};
const member = {
  ...operator,
  id: '01920000-0000-7000-8000-000000000144',
  familyName: 'Member',
  loginEmail: MEMBER,
  locale: 'en-GB',
};
const nobody = {
  ...operator,
  id: '01920000-0000-7000-8000-000000000145',
  familyName: 'Unlinked',
  loginEmail: NOBODY,
};

export async function seed(migratorUrl: string) {
  await withTestMigrator(migratorUrl, async (db, { person, org }) => {
    await db.insert(person).values([operator, member, nobody]);
    await db.insert(org).values(
      SYNTHETIC_ORGS.map((row) => ({
        ...row,
        slug: row.id === ORG_A ? 'synthetic-alpha' : 'synthetic-beta',
        name: row.id === ORG_A ? 'Synthetic Alpha' : 'Synthetic Beta',
      })),
    );
  });
  for (const { id: orgId } of SYNTHETIC_ORGS) {
    await withTestMigrator(
      migratorUrl,
      async (db, tables) => {
        await db
          .insert(tables.orgSettings)
          .values(SYNTHETIC_ORG_SETTINGS.filter((row) => row.orgId === orgId));
        await db.insert(tables.policyBinding).values(
          POLICY_KINDS.map((policy, index) => ({
            orgId,
            policy,
            audience: DEFAULT_POLICY_BINDINGS[policy],
            id: `01920000-0000-7000-8000-00000000072${String(index)}`,
          })),
        );
        for (const person of orgId === ORG_A
          ? [operator, member]
          : [operator]) {
          await db.insert(tables.orgPerson).values({
            orgId,
            id: person.id,
            personId: person.id,
            givenName: person.givenName,
            familyName: person.familyName,
            sharedFields: ['name'],
            overriddenFields: [],
            custom: {},
          });
          await db.insert(tables.roleAssignment).values({
            orgId,
            id: person.id,
            orgPersonId: person.id,
            role: person === operator ? 'org_admin' : 'member',
            validDuring: { from: SYNTHETIC_NOW, to: null },
          });
        }
      },
      orgId,
    );
  }
}

export async function restrictLogin(
  migratorUrl: string,
  org: 'alpha' | 'beta',
  role: 'org_admin' | 'member' | null,
) {
  const orgId = org === 'alpha' ? ORG_A : ORG_B;
  await withTestMigrator(
    migratorUrl,
    async (db, { policyBinding }) => {
      const audience = role
        ? ({
            version: 1,
            root: { kind: 'hasRole', role },
          } as const)
        : DEFAULT_POLICY_BINDINGS.login_access;
      await db
        .insert(policyBinding)
        .values({
          orgId,
          id: '01920000-0000-7000-8000-000000000729',
          policy: 'login_access',
          audience,
        })
        .onConflictDoUpdate({
          target: [policyBinding.orgId, policyBinding.policy],
          set: { audience },
        });
    },
    orgId,
  );
}

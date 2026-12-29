import { timeContext } from '@tactus/clock';
import { runCommand, setPolicyBindingCommand } from '@tactus/commands';
import { generateOrg, seedSyntheticOrgs } from '@tactus/synthetic';
import type { FreshDb } from '@tactus/test-db';
import { ORG_A, ORG_B, SYNTHETIC_NOW, withNow } from '@tactus/test-db/fixtures';
import { vi } from 'vitest';
import { setupWithDb, VALID_ID } from '../src/fixtures/app.ts';
import { orgRequest } from '../src/fixtures/org.ts';

export async function setupReads(freshDb: FreshDb) {
  const { app, pool, clock } = setupWithDb(freshDb);
  const plan = generateOrg({ seed: 'a', orgId: ORG_A });
  const earlier = plan.rows.sectionAssignment.find(
    (a) => a.orgPersonId === plan.handles.member && a.validDuring.to,
  );
  const different = plan.rows.section.find(
    (s) => s.parentSectionId && s.id !== earlier?.sectionId,
  );
  // The generator repeats the same voice part across seasons. Exercise a real change.
  if (!earlier || !different) throw new Error('Missing member history');
  earlier.sectionId = different.id;
  const [a, b] = await seedSyntheticOrgs(pool, [
    plan,
    generateOrg({ seed: 'b', orgId: ORG_B }),
  ]);
  if (!a || !b) throw new Error('Expected two orgs');
  const admin = a.rows.orgPerson.find(
    (p) => p.id === a.handles.admin,
  )?.personId;
  const member = a.rows.orgPerson.find(
    (p) => p.id === a.handles.member,
  )?.personId;
  const former = a.rows.orgPerson.find(
    (p) =>
      p.personId &&
      a.rows.roleAssignment.some((r) => r.orgPersonId === p.id) &&
      !a.rows.roleAssignment.some(
        (r) => r.orgPersonId === p.id && !r.validDuring.to,
      ),
  );
  if (!admin || !member || !former?.personId)
    throw new Error('Expected linked test people');
  const db = await freshDb.migrator();
  await withNow(db, () =>
    db.query(
      'update person set login_email = email, email_verified = true where id = any($1::uuid[])',
      [[admin, member, former.personId]],
    ),
  );
  vi.useFakeTimers({ toFake: ['Date'], now: SYNTHETIC_NOW.epochMilliseconds });
  const request = await orgRequest(app, { orgId: ORG_A, personId: admin });
  return { a, b, app, pool, clock, admin, member, former, request };
}

export async function withFormerLogin(freshDb: FreshDb) {
  const fixture = await setupReads(freshDb);
  const { app, pool, clock, admin, former } = fixture;
  await runCommand(
    pool,
    {
      ...timeContext(clock, null),
      actor: { kind: 'person', id: admin },
      orgId: ORG_A,
      requestId: VALID_ID,
      source: 'admin',
    },
    setPolicyBindingCommand,
    {
      policy: 'login_access',
      audience: {
        version: 1,
        root: {
          kind: 'or',
          of: [
            { kind: 'hasRole', role: 'org_admin' },
            { kind: 'hasRole', role: 'member' },
            { kind: 'people', ids: [former.id] },
          ],
        },
      },
    },
  );
  if (!former.personId) throw new Error('Missing former member');
  const formerRequest = await orgRequest(app, {
    orgId: ORG_A,
    personId: former.personId,
  });
  return { ...fixture, formerRequest };
}

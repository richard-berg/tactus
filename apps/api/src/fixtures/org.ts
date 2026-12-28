import type { FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_PEOPLE,
  PERSON_LINKED,
  PERSON_UNLINKED,
  seedTaxonomy,
  withNow,
} from '@tactus/test-db/fixtures';

import type { createApp } from '../app.ts';
import { sessionCookieFor } from './auth.ts';

/** Reuse one real session across requests to this fixture org. */
export async function orgRequest(
  app: ReturnType<typeof createApp>,
  { personId, orgId }: { personId: string; orgId: string },
) {
  const cookie = await sessionCookieFor(app, personId);
  return (path: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    headers.set('Cookie', cookie);
    if (!headers.has('Sec-Fetch-Site') && !headers.has('Origin')) {
      headers.set('Sec-Fetch-Site', 'same-origin');
    }
    return app.request(`/api/v1/orgs/${orgId}/${path.replace(/^\//, '')}`, {
      ...init,
      headers,
    });
  };
}

export const ADMIN = PERSON_LINKED;
export const MEMBER = PERSON_UNLINKED;
export const ALUM = '01920000-0000-7000-8000-000000014401';
export const ALUM_ORG_PERSON = '01920000-0000-7000-8000-000000014402';
export const MEMBER_ORG_PERSON = ORG_A_PEOPLE[1]?.id ?? '';

/** Keep the two-org admin from seedTaxonomy. Add a one-org member and an alum without a role. */
export async function seedOrgLogins(freshDb: FreshDb) {
  const db = await freshDb.migrator();
  await seedTaxonomy(db);
  await withNow(db, async () => {
    await db.query(
      'update person set login_email = email, email_verified = true where id in ($1, $2)',
      [ADMIN, MEMBER],
    );
    await db.query(
      `insert into person (id, given_name, login_email, email_verified, hide_declined_events)
        values ($1,'Synthetic','alum@example.test',true,false)`,
      [ALUM],
    );
  });
  await asTenant(db, ORG_A, async () => {
    await db.query(
      'update org_person set person_id = $1 where org_id = $2 and id = $3',
      [MEMBER, ORG_A, MEMBER_ORG_PERSON],
    );
    await db.query(
      `insert into org_person (org_id, id, person_id, given_name, shared_fields, overridden_fields)
        values ($1,$2,$3,'Alum','{}','{}')`,
      [ORG_A, ALUM_ORG_PERSON, ALUM],
    );
  });
  return db;
}

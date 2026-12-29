import { z } from '@hono/zod-openapi';
import { Temporal, timeContext } from '@tactus/clock';
import {
  clearPolicyBindingCommand,
  grantRoleCommand,
  runCommand,
  setPolicyBindingCommand,
} from '@tactus/commands';
import { dataClassOf, schema, type InstantRange } from '@tactus/db';
import {
  generateOrg,
  seedSyntheticOrgs,
  SYNTHETIC_SENSITIVE_PREFIX,
} from '@tactus/synthetic';
import { dbTest, type FreshDb } from '@tactus/test-db';
import { ORG_A, ORG_B, SYNTHETIC_NOW, withNow } from '@tactus/test-db/fixtures';
import { afterEach, expect, test, vi } from 'vitest';
import { setupWithDb, VALID_ID } from './fixtures/app.ts';
import { orgRequest } from './fixtures/org.ts';
import {
  field,
  PeoplePage,
  PersonDetail,
  peopleSources,
} from './routes/people.ts';

function unsafeFields(type: z.core.$ZodType, path = ''): string[] {
  const sources = peopleSources.get(type);
  if (sources) {
    const expected = path.startsWith('.personal.') ? 'personal' : 'directory';
    return sources.length &&
      sources.every((column) => dataClassOf(column) === expected)
      ? []
      : [path];
  }
  if (type instanceof z.ZodObject) {
    const fields: Record<string, z.ZodType> = type.shape;
    return Object.entries(fields).flatMap(([key, value]) =>
      unsafeFields(value, path + '.' + key),
    );
  }
  if (type instanceof z.ZodArray) return unsafeFields(type.element, path);
  if (type instanceof z.ZodNullable || type instanceof z.ZodOptional)
    return unsafeFields(type.unwrap(), path);
  return ['.asOf', '.nextCursor'].includes(path) ? [] : [path];
}

test('every people response field declares directory sources or gated personal sources', () => {
  expect(unsafeFields(PeoplePage)).toEqual([]);
  expect(unsafeFields(PersonDetail)).toEqual([]);
  expect(
    unsafeFields(
      z.object({
        unmapped: z.string(),
        leaked: field(z.string(), schema.orgPerson.email),
        personal: z.object({
          notes: field(z.string(), schema.audition.auditionNotes),
        }),
      }),
    ),
  ).toEqual(['.unmapped', '.leaked', '.personal.notes']);
});

async function setup(freshDb: FreshDb) {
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

afterEach(() => {
  vi.useRealTimers();
});

const active = ({ from, to }: InstantRange) =>
  Temporal.Instant.compare(from, SYNTHETIC_NOW) <= 0 &&
  (!to || Temporal.Instant.compare(to, SYNTHETIC_NOW) > 0);

dbTest(
  'ID pages cover just this org once, with active sections and no sensitive data in any projection',
  async ({ freshDb }) => {
    const { a, request } = await setup(freshDb);
    const people: z.infer<typeof PeoplePage>['items'] = [];
    let cursor: string | null = null;
    do {
      const res = await request(
        'people?limit=5' + (cursor ? '&cursor=' + cursor : ''),
      );
      expect(res.status).toBe(200);
      const body = await res.text();
      expect(body).not.toContain(SYNTHETIC_SENSITIVE_PREFIX);
      const data = PeoplePage.parse(JSON.parse(body));
      expect(data.asOf).toBe(SYNTHETIC_NOW.toString());
      if (cursor) expect(data.sectionOptions).toBeUndefined();
      else {
        expect(data.sectionOptions?.map((s) => s.sectionId).sort()).toEqual(
          a.rows.section.map((s) => s.id).sort(),
        );
        // Tiny has two levels, with no assignments directly on the roots.
        for (const option of data.sectionOptions ?? []) {
          const expected = a.rows.section.filter(
            (s) =>
              s.id === option.sectionId ||
              s.parentSectionId === option.sectionId,
          );
          expect(option.matchingSectionIds.toSorted()).toEqual(
            expected.map((s) => s.id).sort(),
          );
        }
      }
      expect(data.items.length).toBeLessThanOrEqual(5);
      people.push(...data.items);
      expect(people.length).toBeLessThanOrEqual(a.rows.orgPerson.length);
      cursor = data.nextCursor;
      if (cursor)
        expect(Buffer.from(cursor, 'base64url').toString()).toBe(
          people.at(-1)?.id,
        );
    } while (cursor !== null);
    expect(people.map((p) => p.id)).toEqual(
      a.rows.orgPerson.map((p) => p.id).sort(),
    );
    for (const person of people) {
      const profile = a.rows.orgPerson.find((p) => p.id === person.id);
      expect(person.linked).toBe(profile?.personId !== null);
      const current = a.rows.sectionAssignment.filter(
        (f) => f.orgPersonId === person.id && active(f.validDuring),
      );
      expect(person.sections.map((s) => s.sectionId)).toEqual(
        current.map((f) => f.sectionId),
      );
      const res = await request('people/' + person.id);
      expect(res.status).toBe(200);
      const body = await res.text();
      expect(body).not.toContain(SYNTHETIC_SENSITIVE_PREFIX);
      const detail = PersonDetail.parse(JSON.parse(body));
      expect(detail).toMatchObject({
        ...person,
        asOf: SYNTHETIC_NOW.toString(),
        personal: {
          email: profile?.email,
          phone: profile?.phone,
          address: profile?.address,
          birthday: profile?.birthday?.toString() ?? null,
        },
      });
      expect(detail.groups.map((g) => g.id).sort()).toEqual(
        a.rows.groupMembership
          .filter((m) => m.orgPersonId === person.id && active(m.validDuring))
          .map((m) => m.groupId)
          .sort(),
      );
      expect(detail.positions.map((g) => g.id).sort()).toEqual(
        a.rows.positionHolder
          .filter((m) => m.orgPersonId === person.id && active(m.validDuring))
          .map((m) => m.positionId)
          .sort(),
      );
    }
  },
);

dbTest(
  'history hides later facts, clips open ranges and switches sections at the exact boundary',
  async ({ freshDb }) => {
    const { a, request } = await setup(freshDb);
    const facts = a.rows.sectionAssignment.filter(
      (f) => f.orgPersonId === a.handles.member,
    );
    const old = facts.find((f) => f.validDuring.to);
    const current = facts.find((f) => !f.validDuring.to);
    if (!old?.validDuring.to || !current)
      throw new Error('Missing section change');
    const boundary = old.validDuring.to;
    for (const before of [true, false]) {
      const asOf = (
        before ? boundary.subtract({ microseconds: 1 }) : boundary
      ).toString();
      const headers = { 'Tactus-As-Of': asOf };
      const data = PeoplePage.parse(
        await (await request('people', { headers })).json(),
      );
      const detail = PersonDetail.parse(
        await (await request('people/' + a.handles.member, { headers })).json(),
      );
      const expected = before ? old : current;
      expect(data.asOf).toBe(asOf);
      expect(detail.asOf).toBe(asOf);
      expect(
        data.items.find((p) => p.id === a.handles.member)?.sections,
      ).toEqual(detail.sections);
      expect(detail.sections.map((s) => s.sectionId)).toEqual([
        expected.sectionId,
      ]);
      expect(detail.sectionHistory).toHaveLength(before ? 1 : 2);
      expect(detail.sectionHistory[0]).toMatchObject({
        section: { sectionId: expected.sectionId },
        from: expected.validDuring.from.toString(),
        to: null,
      });
      if (!before) expect(detail.sectionHistory[1]?.to).toBe(asOf);
      for (const m of [...detail.groups, ...detail.positions]) {
        expect(m.to).toBeNull();
        expect(Temporal.Instant.compare(m.from, asOf)).toBeLessThanOrEqual(0);
      }
    }
  },
);

dbTest(
  'foreign people return the uniform 404 and bad page parameters identify the field',
  async ({ freshDb }) => {
    const { b, request } = await setup(freshDb);
    const bodies = [];
    for (const path of [
      'people/' + b.handles.admin,
      'people/' + VALID_ID,
      'missing',
    ]) {
      const res = await request(path);
      expect(res.status).toBe(404);
      const body: unknown = await res.json();
      bodies.push({
        ...z.looseObject({ instance: z.string() }).parse(body),
        instance: null,
      });
    }
    expect(bodies[0]).toEqual(bodies[2]);
    expect(bodies[1]).toEqual(bodies[2]);
    for (const q of [
      'cursor=bad',
      'cursor=' + 'a'.repeat(48),
      'limit=0',
      'limit=501',
    ]) {
      const res = await request('people?' + q);
      expect(res.status).toBe(422);
      expect(await res.json()).toMatchObject({
        type: 'https://jointactus.com/problems/validation-failed',
        errors: [{ pointer: '/query/' + q.slice(0, q.indexOf('=')) }],
      });
    }
  },
);

async function withFormerLogin(freshDb: FreshDb) {
  const fixture = await setup(freshDb);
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

dbTest(
  'members see no personal fields even on their own profile and login alone grants neither operation',
  async ({ freshDb }) => {
    const { a, app, member, formerRequest } = await withFormerLogin(freshDb);
    const memberRequest = await orgRequest(app, {
      orgId: ORG_A,
      personId: member,
    });
    const path = 'people/' + a.handles.member;
    const detail = await memberRequest(path);
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({ personal: null });
    for (const target of ['people', path]) {
      const response = await formerRequest(target);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        type: 'https://jointactus.com/problems/forbidden',
      });
    }
  },
);

dbTest(
  'invariant 52: a scoped role can browse the directory but read profiles only in its group',
  async ({ freshDb }) => {
    const { a, b, pool, clock, admin, former, formerRequest } =
      await withFormerLogin(freshDb);
    const listed = new Set(
      a.rows.roleAssignment
        .filter(
          (r) =>
            active(r.validDuring) &&
            (r.role === 'org_admin' || r.role === 'member'),
        )
        .map((r) => r.orgPersonId),
    );
    const membership = a.rows.groupMembership.find(
      (m) => active(m.validDuring) && listed.has(m.orgPersonId),
    );
    if (!membership) throw new Error('Expected an active group');
    const { groupId, orgPersonId } = membership;
    const outside = a.rows.orgPerson.find(
      (p) =>
        listed.has(p.id) &&
        !a.rows.groupMembership.some(
          (m) =>
            m.groupId === groupId &&
            m.orgPersonId === p.id &&
            active(m.validDuring),
        ),
    );
    if (!outside) throw new Error('Expected a person outside the group');

    await runCommand(
      pool,
      {
        ...timeContext(clock, null),
        actor: { kind: 'person', id: admin },
        orgId: ORG_A,
        requestId: '01920000-0000-7000-8000-000000000733',
        source: 'admin',
      },
      grantRoleCommand,
      { orgPersonId: former.id, role: 'section_leader', scopeGroupId: groupId },
    );

    const directory = await formerRequest('people');
    expect(directory.status).toBe(200);
    expect(
      PeoplePage.parse(await directory.json()).items.map((p) => p.id),
    ).toContain(outside.id);
    const inside = await formerRequest('people/' + orgPersonId);
    expect(inside.status).toBe(200);
    expect(await inside.json()).toMatchObject({
      id: orgPersonId,
      personal: null,
    });
    const denied = await formerRequest('people/' + outside.id);
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({
      type: 'https://jointactus.com/problems/forbidden',
    });

    const hidden = await formerRequest('people/' + a.handles.alum);
    expect(hidden.status).toBe(404);
    const foreign = await formerRequest('people/' + b.handles.member);
    const unknown = await formerRequest('missing');
    expect(foreign.status).toBe(404);
    expect(unknown.status).toBe(404);
    const body = z.looseObject({ instance: z.string() });
    expect({ ...body.parse(await foreign.json()), instance: null }).toEqual({
      ...body.parse(await unknown.json()),
      instance: null,
    });
  },
);

dbTest(
  'directory_listing restricts pages before the limit and hides direct profiles even when cleared',
  async ({ freshDb }) => {
    const {
      a,
      app,
      pool,
      clock,
      admin,
      member,
      request: adminRequest,
    } = await setup(freshDb);
    const request = await orgRequest(app, { orgId: ORG_A, personId: member });
    const ids = a.rows.orgPerson.map((p) => p.id).sort();
    // Select three widely separated IDs so a filter applied after paging would miss them.
    const listed = ids.filter(
      (_, i) => i === 2 || i === 6 || i === ids.length - 1,
    );
    const hidden = ids[0];
    const visible = listed[0];
    if (!hidden || !visible) throw new Error('Missing test people');
    const context = {
      ...timeContext(clock, null),
      actor: { kind: 'person', id: admin },
      orgId: ORG_A,
      requestId: VALID_ID,
      source: 'admin',
    } as const;
    const policy = 'directory_listing';
    await runCommand(pool, context, setPolicyBindingCommand, {
      policy,
      audience: { version: 1, root: { kind: 'people', ids: listed } },
    });
    const first = PeoplePage.parse(
      await (await request('people?limit=2')).json(),
    );
    expect(first.items.map((p) => p.id)).toEqual(listed.slice(0, 2));
    if (!first.nextCursor) throw new Error('Missing next cursor');
    const last = PeoplePage.parse(
      await (await request('people?limit=2&cursor=' + first.nextCursor)).json(),
    );
    expect(last.items.map((p) => p.id)).toEqual(listed.slice(2));
    expect(last.nextCursor).toBeNull();
    expect((await request('people/' + visible)).status).toBe(200);
    expect((await request('people/' + hidden)).status).toBe(404);
    expect((await adminRequest('people/' + hidden)).status).toBe(200);
    await runCommand(pool, context, clearPolicyBindingCommand, { policy });
    const empty = await request('people');
    expect(empty.status).toBe(200);
    expect(await empty.json()).toMatchObject({ items: [], nextCursor: null });
    expect((await request('people/' + visible)).status).toBe(404);
    const full = PeoplePage.parse(await (await adminRequest('people')).json());
    expect(full.items.map((p) => p.id)).toEqual(ids);
    expect((await adminRequest('people/' + visible)).status).toBe(200);
  },
);

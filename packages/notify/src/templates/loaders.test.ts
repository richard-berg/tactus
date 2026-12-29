import { FixedClock, Temporal, timeContext } from '@tactus/clock';
import { dbTest } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_EVENTS,
  ORG_A_PEOPLE,
  ORG_A_PRODUCTIONS,
  ORG_B_EVENTS,
  ORG_B_PEOPLE,
  ORG_B_PRODUCTIONS,
  seedAttendance,
  seedLeave,
  seedRosters,
  SYNTHETIC_NOW,
} from '@tactus/test-db/fixtures';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect } from 'vitest';
import { loadMergeData, renderForRecipient } from './loaders.ts';
import { compileTemplate } from './engine.ts';
import { CATALOGS } from './catalogs/index.ts';

dbTest(
  'invariant 22: a leave mark can empty a recipient’s event list without changing the production’s first event or performance',
  async ({ freshDb }) => {
    const migrator = await freshDb.migrator();
    await seedLeave(migrator);
    const productionId = ORG_A_PRODUCTIONS.winter;
    await asTenant(migrator, ORG_A, () =>
      migrator.query(
        "update event set status='cancelled' where org_id=$1 and production_id=$2 and id<>$3",
        [ORG_A, productionId, ORG_A_EVENTS.winter.rehearsal2],
      ),
    );
    const app = await freshDb.app();
    await asTenant(app, ORG_A, async () => {
      const [lin] = ORG_A_PEOPLE;
      if (!lin) throw new Error('Missing recipient');
      const data = await loadMergeData(
        drizzle({ client: app }),
        {
          ...timeContext(new FixedClock(SYNTHETIC_NOW), null),
          orgId: ORG_A,
          appOrigin: 'https://app.example.test',
        },
        {
          kind: 'production_start_relative',
          orgPersonIds: [lin.id],
          subject: { type: 'production', id: productionId },
        },
      );
      expect(data.get(lin.id)).toMatchObject({
        production: {
          first_event: { title: 'Synthetic rehearsal 2' },
          performance: { title: 'Synthetic rehearsal 2' },
          events: [],
        },
      });
    });
  },
);

dbTest(
  'batch loads only current tenant and visible RSVPs, with canonical production edges and configured URLs',
  async ({ freshDb }) => {
    const migrator = await freshDb.migrator();
    await seedRosters(migrator);
    await seedAttendance(migrator);
    const app = await freshDb.app();
    await asTenant(app, ORG_A, async () => {
      const tx = drizzle({ client: app });
      const clock = new FixedClock(SYNTHETIC_NOW);
      const ctx = {
        ...timeContext(clock, null),
        orgId: ORG_A,
        appOrigin: 'https://app.example.test',
      };
      const [lin, alto, other] = [
        ORG_A_PEOPLE[0],
        ORG_A_PEOPLE[1],
        ORG_B_PEOPLE[0],
      ];
      if (!lin || !alto || !other) throw new Error('Missing fixture');
      const orgPersonIds = [lin.id, alto.id, other.id];
      const id = ORG_A_EVENTS.winter.rehearsal1;
      const args = {
        kind: 'event_relative',
        orgPersonIds,
        subject: { type: 'event', id },
      } as const;
      const data = await loadMergeData(tx, ctx, args);
      const url = ctx.appOrigin + '/o/org-a';
      expect(data.size).toBe(2);
      expect(
        await loadMergeData(tx, { ...ctx, orgId: ORG_A.toUpperCase() }, args),
      ).toEqual(data);
      expect(data.get(lin.id)).toEqual({
        org: { name: 'Synthetic Org A' },
        app: { url },
        now: SYNTHETIC_NOW.toString(),
        recipient: {
          first_name: 'Lin',
          display_name: 'Lin Linked',
          rsvp: 'yes',
        },
        event: {
          title: 'Synthetic rehearsal 1',
          starts_at: '2026-11-10T00:00:00Z',
          ends_at: '2026-11-10T02:30:00Z',
          call_at: '',
          time_zone: 'America/New_York',
          location: 'Synthetic Rehearsal Room',
          status: 'scheduled',
          url: url + '/events/' + id,
          production: { name: 'Synthetic Winter Concert' },
        },
      });
      expect(data.get(alto.id)).toMatchObject({
        recipient: { first_name: 'Al', display_name: 'Al', rsvp: 'maybe' },
      });
      const past = Temporal.Instant.from('2026-10-21T12:00:00Z');
      const travel = { ...ctx, ...timeContext(clock, { instant: past }) };
      const previous = await loadMergeData(tx, travel, args);
      expect(previous.get(lin.id)).toMatchObject({
        recipient: { rsvp: 'yes' },
      });
      expect(previous.get(alto.id)).toMatchObject({
        recipient: { rsvp: '' },
        now: past.toString(),
      });
      const imported = await loadMergeData(
        tx,
        {
          ...ctx,
          ...timeContext(clock, {
            instant: Temporal.Instant.from('2025-01-01T00:00:00Z'),
          }),
        },
        {
          ...args,
          subject: { type: 'event', id: ORG_A_EVENTS.spring.rehearsal2 },
        },
      );
      expect(imported.get(lin.id)).toMatchObject({ recipient: { rsvp: 'no' } });
      const productionId = ORG_A_PRODUCTIONS.winter;
      const productions = await loadMergeData(tx, ctx, {
        kind: 'production_start_relative',
        orgPersonIds,
        subject: { type: 'production', id: productionId },
      });
      const recurring = await loadMergeData(tx, ctx, {
        kind: 'recurring',
        orgPersonIds,
        contextProduction: productionId,
      });
      const expected = {
        name: 'Synthetic Winter Concert',
        url: url + '/productions/' + productionId,
        season: { name: '2026-27' },
        first_event: {
          title: 'Synthetic rehearsal 1',
          starts_at: '2026-11-10T00:00:00Z',
          time_zone: 'America/New_York',
        },
        performance: {
          title: 'Synthetic concert',
          starts_at: '2026-12-05T01:00:00Z',
          time_zone: 'America/New_York',
        },
      };
      const compiled = compileTemplate(
        {
          subject: '{{ recipient.first_name }}',
          body: '{% for e in production.events %}{{ e.title }};{% endfor %}',
        },
        CATALOGS.production_start_relative,
      );
      if ('issues' in compiled) throw new Error('Invalid fixture');
      for (const person of [lin, alto]) {
        expect(productions.get(person.id)).toMatchObject({
          production: expected,
        });
        expect(recurring.get(person.id)).toMatchObject({
          context_production: expected,
        });
        const rendered = await renderForRecipient(
          compiled,
          productions.get(person.id),
          { locale: 'en', timeZone: 'UTC' },
        );
        expect(rendered.text.split(';')).toHaveLength(7);
        expect(rendered.text).toMatch(
          /^Synthetic rehearsal 1;.*Synthetic concert;$/,
        );
        expect(rendered.text).not.toContain('rehearsal 0');
      }
      const plain = await loadMergeData(tx, ctx, {
        kind: 'recurring',
        orgPersonIds,
      });
      expect(plain.get(lin.id)).not.toHaveProperty('context_production');
      expect(
        (
          await loadMergeData(tx, ctx, {
            ...args,
            subject: { type: 'event', id: ORG_B_EVENTS.spring.concert },
          })
        ).size,
      ).toBe(0);
      expect(
        (
          await loadMergeData(tx, ctx, {
            kind: 'production_start_relative',
            orgPersonIds,
            subject: { type: 'production', id: ORG_B_PRODUCTIONS.winter },
          })
        ).size,
      ).toBe(0);
      expect(
        (
          await loadMergeData(tx, ctx, {
            kind: 'recurring',
            orgPersonIds,
            contextProduction: ORG_B_PRODUCTIONS.winter,
          })
        ).size,
      ).toBe(0);
    });
  },
);

import { truncateInstant } from '@tactus/db';
import { isAfter } from '../calendar.ts';
import { rosterRules } from '../rosters.ts';
import { pickShare, type GenerationStage } from './context.ts';

const NOTES = [
  'running a few minutes late',
  'need to leave early',
  'coming straight from work',
  'will confirm the day before',
];

/**
 * RSVPs by expected singers, recorded before their events start: `responseRate` of past events, and
 * half that of future ones. The next and the cancelled rehearsal always have one.
 */
export const rsvpsStage: GenerationStage = {
  name: 'rsvps',
  after: ['rosters'],
  generate(ctx) {
    const { shape, rows, rng, orgId, anchor, handles } = ctx;
    const { responseRate, valueMix, noteRate, adminShare } = shape.rsvp;
    const roster = rosterRules(rows, shape.timeZone);
    const linked = new Set(
      rows.orgPerson.filter((p) => p.personId !== null).map((p) => p.id),
    );
    for (const event of rows.event) {
      const expected = roster.expected(event);
      const future = isAfter(event.startsAt, anchor);
      const rate = future ? responseRate / 2 : responseRate;
      const answering = expected.filter(() => rng.chance(rate));
      const needsOne =
        event.id === handles.nextRehearsal ||
        event.id === handles.cancelledEvent;
      if (needsOne && answering.length === 0) {
        answering.push(...expected.slice(0, 1));
      }
      for (const orgPersonId of answering) {
        const hours = rng.int(1, 14 * 24);
        const recordedAt = truncateInstant(
          (future ? anchor : event.startsAt).subtract({ hours }),
        );
        rows.rsvp.push({
          orgId,
          id: ctx.newId(),
          orgPersonId,
          eventId: event.id,
          value: pickShare(rng, [
            ['yes', valueMix.yes],
            ['partial', valueMix.partial],
            ['no', valueMix.no],
          ]),
          note: rng.chance(noteRate) ? rng.pick(NOTES) : null,
          // Draw once per answer so linking a person cannot shift later draws.
          source:
            rng.chance(adminShare) || !linked.has(orgPersonId)
              ? 'admin'
              : 'self',
          recordedAt,
          answerChangedAt: recordedAt,
          answerImported: false,
        });
      }
    }
  },
};

import { isAfter } from '../calendar.ts';
import { SYNTHETIC_SENSITIVE_PREFIX } from '../constants.ts';
import { rosterRules } from '../rosters.ts';
import { pickShare, required, type GenerationStage } from './context.ts';

const NOTES = [
  'sent a message beforehand',
  'arrived after warm-ups',
  'left at the break',
  'no word',
];

/**
 * Marks for expected singers at ended, tracked, non-cancelled events, by their reliability tier. A
 * `no` RSVP is Absent or Excused; arriving late is Late, or Partial at a retreat. `unmarkedRate` of
 * the cells are left unmarked, and leave-covered ones to the leave's approval. `member` is always
 * marked at `pastRehearsal`.
 */
export const attendanceStage: GenerationStage = {
  name: 'attendance',
  after: ['rsvps', 'leaves'],
  generate(ctx) {
    const { shape, rows, rng, orgId, anchor, handles } = ctx;
    const value = (name: string) =>
      required(rows.attendanceValueDef.find((d) => d.name === name)).id;
    const present = value('Present');
    const late = value('Late');
    const partial = value('Partial');
    const absent = value('Absent');
    const excused = value('Excused');
    const roster = rosterRules(rows, shape.timeZone);
    const declined = new Set(
      rows.rsvp
        .filter((r) => r.value === 'no')
        .map((r) => `${r.orgPersonId} ${r.eventId}`),
    );
    const tiers = rng.fork('tiers');
    const rates = new Map<string, number>();
    const presentRate = (orgPersonId: string) => {
      const known = rates.get(orgPersonId);
      if (known !== undefined) return known;
      const rate = pickShare(
        tiers,
        shape.reliabilityTiers.map((t) => [t.presentRate, t.share] as const),
      );
      rates.set(orgPersonId, rate);
      return rate;
    };
    const { notPresentMix } = shape;

    for (const event of rows.event) {
      if (!roster.tracked(event) || isAfter(event.endsAt, anchor)) continue;
      const retreat = event.weightOverride === '2.00';
      for (const orgPersonId of roster.expected(event)) {
        if (roster.onLeave(orgPersonId, event)) continue;
        const sure =
          orgPersonId === handles.member && event.id === handles.pastRehearsal;
        if (!sure && rng.chance(shape.unmarkedRate)) continue;
        let mark = present;
        if (declined.has(`${orgPersonId} ${event.id}`)) {
          mark = rng.chance(shape.absentGivenNoRsvp) ? absent : excused;
        } else if (!rng.chance(presentRate(orgPersonId))) {
          mark = pickShare(rng, [
            [retreat ? partial : late, notPresentMix.late],
            [absent, notPresentMix.absent],
            [excused, notPresentMix.excused],
          ]);
        }
        const noted = mark !== present && rng.chance(shape.attendanceNoteRate);
        rows.attendance.push({
          orgId,
          id: ctx.newId(),
          orgPersonId,
          eventId: event.id,
          attendanceValueDefId: mark,
          source: 'admin',
          attendanceNote: noted
            ? `${SYNTHETIC_SENSITIVE_PREFIX}${rng.pick(NOTES)}`
            : null,
          recordedAt: event.endsAt,
          leaveId: null,
        });
      }
    }
  },
};

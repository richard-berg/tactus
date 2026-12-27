// The aggregate shape of an org. The preset values are generic placeholders, not taken from any real
// choir (ADR-024); #42 retunes `reference`.
import { IanaTimeZone, LocaleTag } from '@tactus/domain';
import { z } from 'zod';

const rate = z.number().min(0).max(1);
const count = (min: number, max: number) => z.int().min(min).max(max);
const range = (min: number, max: number) =>
  z
    .tuple([count(min, max), count(min, max)])
    .refine(([from, to]) => from <= to, { error: 'min is above max' });
/** Aggregate shares must sum to 1 within an inclusive tolerance of 0.001. */
export const sumsToOne = (shares: readonly number[]) => {
  // Sum the shortest decimal forms as integers so splitting a share cannot
  // round a boundary total out of range. Start in thousandths and scale up as needed.
  let places = 3;
  let total = 0n;
  for (const share of shares) {
    const [coefficient = '', exponent = '0'] = String(share).split('e');
    const [whole = '', fraction = ''] = coefficient.split('.');
    const sharePlaces = fraction.length - Number(exponent);
    if (sharePlaces > places) {
      total *= 10n ** BigInt(sharePlaces - places);
      places = sharePlaces;
    }
    total += BigInt(whole + fraction) * 10n ** BigInt(places - sharePlaces);
  }
  const thousandth = 10n ** BigInt(places - 3);
  return total >= 999n * thousandth && total <= 1001n * thousandth;
};
const mix = <K extends string>(shares: Record<K, typeof rate>) =>
  z.strictObject(shares).refine((m) => sumsToOne(Object.values(m)), {
    error: 'the shares of a mix must sum to 1',
  });
const label = z.string().trim().min(1).max(100);
const abbreviation = z.string().trim().min(1).max(20);

const leaf = z.strictObject({ name: label, abbreviation, share: rate });
const parent = z.strictObject({
  name: label,
  abbreviation,
  sections: z.array(leaf).min(1),
});

export const orgShapeSchema = z
  .strictObject({
    timeZone: IanaTimeZone,
    locale: LocaleTag,
    /** A season runs from the 1st of this month through the day before it a year later. */
    seasonStartMonth: count(1, 12),
    /** Complete seasons before the current one. The next season is always planned. */
    pastSeasons: count(1, 20),
    /** Parents, each with leaf sections. The leaves' shares sum to 1. */
    sections: z.array(parent).min(1),
    /** Singers per season, exactly. */
    activeMembers: count(1, 1000),
    returnRate: rate,
    sectionChangeRate: rate,
    /** Staff and board, with no section. */
    nonSingers: count(1, 1000),
    /** The share of OrgPersons linked to a Person. */
    linkedRate: rate,
    concertCycles: count(1, 12),
    gigs: count(0, 50),
    /** At least 3, so a cycle in progress has a past and a next rehearsal. */
    rehearsalsPerCycle: range(3, 51),
    concertsPerCycle: range(1, 3),
    /** In wall-clock time; `weekday` is ISO (1 = Monday). */
    rehearsal: z.strictObject({
      weekday: count(1, 7),
      start: z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/),
      minutes: count(15, 600),
    }),
    retreatsPerSeason: count(1, 12),
    standaloneEventsPerSeason: count(0, 100),
    cancelledEventRate: rate,
    /** Open, org-wide `org_admin` assignments, held by non-singers. */
    admins: count(1, 100),
    auditions: z.strictObject({
      /** Accepted auditions (the next season's new singers) out of all of a season's. */
      acceptRate: z.number().min(0.01).max(1),
      /** Over the others. */
      outcomeMix: mix({ waitlisted: rate, declined: rate, withdrawn: rate }),
    }),
    /** A singer's first roster state in a concert cycle. */
    rosterMix: mix({ yes: rate, partial: rate, maybe: rate, no: rate }),
    /** The share of roster entries that change state once. */
    rosterChangeRate: rate,
    /** Mean off-roster event overrides per Partial singer and cycle. */
    partialOffEvents: z.number().min(0).max(50),
    rsvp: z.strictObject({
      /** Of expected past events; future ones get half. */
      responseRate: rate,
      valueMix: mix({ yes: rate, partial: rate, no: rate }),
      noteRate: rate,
      adminShare: rate,
    }),
    /** Each singer is in one tier. */
    reliabilityTiers: z
      .array(z.strictObject({ share: rate, presentRate: rate }))
      .min(1)
      .refine((tiers) => sumsToOne(tiers.map((t) => t.share)), {
        error: 'tier shares must sum to 1',
      }),
    notPresentMix: mix({ late: rate, absent: rate, excused: rate }),
    absentGivenNoRsvp: rate,
    /** Expected past cells left unmarked; they count as absent (R3). */
    unmarkedRate: rate,
    attendanceNoteRate: rate,
    /** Approved leaves per season with singers. */
    leavesPerSeason: count(0, 100),
    leaveWeeks: range(1, 26),
    groups: z.strictObject({
      chorusEmails: rate,
      socialEmails: rate,
      boardSize: count(1, 100),
    }),
  })
  .refine(
    (s) => sumsToOne(s.sections.flatMap((p) => p.sections.map((l) => l.share))),
    { error: 'section shares must sum to 1' },
  )
  .refine(
    (s) => {
      const names = s.sections.flatMap((p) => [
        p.name,
        ...p.sections.map((l) => l.name),
      ]);
      return new Set(names).size === names.length;
    },
    { error: 'section names must be unique' },
  )
  .refine((s) => s.concertCycles * (s.rehearsalsPerCycle[1] + 1) <= 52, {
    error: 'the cycles do not fit in a year',
  })
  .refine((s) => s.retreatsPerSeason <= s.concertCycles, {
    error: 'at most one retreat per cycle',
  })
  .refine((s) => s.admins <= s.nonSingers, {
    error: 'admins are non-singers',
  });
export type OrgShape = z.infer<typeof orgShapeSchema>;

const voicePart = (
  name: string,
  initial: string,
  first: number,
  second: number,
) => ({
  name,
  abbreviation: initial,
  sections: [
    { name: `${name} 1`, abbreviation: `${initial}1`, share: first },
    { name: `${name} 2`, abbreviation: `${initial}2`, share: second },
  ],
});

const common = {
  timeZone: 'America/New_York',
  locale: 'en-US',
  seasonStartMonth: 9,
  sections: [
    voicePart('Soprano', 'S', 0.14, 0.14),
    voicePart('Alto', 'A', 0.13, 0.13),
    voicePart('Tenor', 'T', 0.11, 0.11),
    voicePart('Bass', 'B', 0.12, 0.12),
  ],
  returnRate: 0.75,
  rehearsal: { weekday: 1, start: '19:00', minutes: 180 },
  retreatsPerSeason: 1,
  auditions: {
    acceptRate: 0.4,
    outcomeMix: { waitlisted: 0.25, declined: 0.5, withdrawn: 0.25 },
  },
  rosterMix: { yes: 0.8, partial: 0.07, maybe: 0.05, no: 0.08 },
  reliabilityTiers: [
    { share: 0.6, presentRate: 0.95 },
    { share: 0.3, presentRate: 0.85 },
    { share: 0.1, presentRate: 0.6 },
  ],
  notPresentMix: { late: 0.35, absent: 0.45, excused: 0.2 },
  absentGivenNoRsvp: 0.9,
};

const responses = {
  responseRate: 0.7,
  valueMix: { yes: 0.86, partial: 0.04, no: 0.1 },
};

export const PRESETS: {
  readonly tiny: OrgShape;
  readonly reference: OrgShape;
} = {
  tiny: {
    ...common,
    pastSeasons: 1,
    activeMembers: 12,
    sectionChangeRate: 0,
    nonSingers: 2,
    linkedRate: 0.75,
    concertCycles: 1,
    gigs: 1,
    rehearsalsPerCycle: [3, 3],
    concertsPerCycle: [1, 1],
    standaloneEventsPerSeason: 1,
    cancelledEventRate: 0,
    admins: 1,
    rosterChangeRate: 0.25,
    partialOffEvents: 1,
    rsvp: { ...responses, noteRate: 0.25, adminShare: 0.25 },
    unmarkedRate: 0.05,
    attendanceNoteRate: 0.5,
    leavesPerSeason: 1,
    leaveWeeks: [2, 2],
    groups: { chorusEmails: 0.9, socialEmails: 0.5, boardSize: 3 },
  },
  reference: {
    ...common,
    pastSeasons: 3,
    activeMembers: 60,
    sectionChangeRate: 0.05,
    nonSingers: 6,
    linkedRate: 0.85,
    concertCycles: 4,
    gigs: 2,
    rehearsalsPerCycle: [6, 10],
    concertsPerCycle: [1, 2],
    standaloneEventsPerSeason: 4,
    cancelledEventRate: 0.02,
    admins: 2,
    rosterChangeRate: 0.1,
    partialOffEvents: 2,
    rsvp: { ...responses, noteRate: 0.05, adminShare: 0.1 },
    unmarkedRate: 0.02,
    attendanceNoteRate: 0.1,
    leavesPerSeason: 3,
    leaveWeeks: [2, 6],
    groups: { chorusEmails: 0.95, socialEmails: 0.6, boardSize: 7 },
  },
};

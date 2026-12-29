import { z } from 'zod';
import type { RsvpValue } from '../attendance.ts';
import { HexColor } from '../structure.ts';

const sectionId = z.uuid().nullable();
export const PersonRef = z.object({
  orgPersonId: z.uuid(),
  displayName: z.string(),
  sectionId,
});
export type PersonRef = z.infer<typeof PersonRef>;

// An explicit object also makes every status required in the generated client.
const count = z.int().nonnegative();
const counts = z.strictObject({
  confirmed: count,
  maybe: count,
  absent: count,
  excused: count,
  not_marked: count,
});
export const PreRehearsalStatus = counts.keyof();
export type PreRehearsalStatus = z.infer<typeof PreRehearsalStatus>;

export const PreRehearsalDashboard = z.object({
  asOf: z.iso.datetime(),
  event: z.object({
    id: z.uuid(),
    title: z.string(),
    startsAt: z.iso.datetime(),
    endsAt: z.iso.datetime(),
    timeZone: z.string(),
    productionId: z.uuid(),
    productionName: z.string(),
  }),
  sections: z.array(
    z.object({
      sectionId,
      name: z.string(),
      abbreviation: z.string().nullable(),
      color: HexColor.nullable(),
    }),
  ),
  rows: z.array(z.object({ sectionId, counts })),
  totals: counts,
  lists: z.object({
    absent: z.array(PersonRef),
    partial: z.array(PersonRef),
    virtual: z.array(PersonRef),
    maybe: z.array(PersonRef),
    excused: z.array(PersonRef),
    notMarked: z.array(PersonRef),
  }),
});
export type PreRehearsalDashboard = z.infer<typeof PreRehearsalDashboard>;

/** A visible excuse wins even over a partial or virtual RSVP. Other marks have no effect. */
export function preRehearsalStatus(
  rsvp: RsvpValue | null,
  excused: boolean,
): PreRehearsalStatus {
  if (excused) return 'excused';
  switch (rsvp) {
    case null:
      return 'not_marked';
    case 'maybe':
      return 'maybe';
    case 'no':
      return 'absent';
    case 'yes':
    case 'partial':
    case 'virtual':
      return 'confirmed';
  }
}

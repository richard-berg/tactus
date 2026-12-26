// Structure (domain model §2, #31): ensembles, sections, section assignments, and seasons. Input
// contracts for the structure commands, and the one definition of "these local dates, as instants".
// Every error message here is fixed text that never quotes the input.
import { Temporal } from '@tactus/clock';
import { z } from 'zod';

/** The `ensemble` columns `ensemble.update` may change, as `ensemble.changed` names them. */
export const ENSEMBLE_FIELDS = ['name', 'is_default'] as const;
export type EnsembleField = (typeof ENSEMBLE_FIELDS)[number];

/** The `section` columns `section.update` may change, as `section.changed` names them. */
export const SECTION_FIELDS = [
  'name',
  'abbreviation',
  'color',
  'sort_order',
  'parent_section_id',
  'retired_at',
] as const;
export type SectionField = (typeof SECTION_FIELDS)[number];

/** The `season` columns `season.update` may change, as `season.changed` names them. */
export const SEASON_FIELDS = ['name', 'starts_on', 'ends_on'] as const;
export type SeasonField = (typeof SEASON_FIELDS)[number];

/** `#rrggbb`, trimmed and lower-cased before it's checked. */
export const HexColor = z
  .string({ error: 'Invalid color' })
  .trim()
  .toLowerCase()
  .regex(/^#[0-9a-f]{6}$/, { error: 'Invalid color' });

const name = (error: string) =>
  z.string({ error }).trim().min(1, { error }).max(120, { error });

export const EnsembleName = name('Invalid ensemble name');
export const SectionName = name('Invalid section name');
export const SeasonName = name('Invalid season name');

/** A short label such as `S1`. */
export const SectionAbbreviation = z
  .string({ error: 'Invalid abbreviation' })
  .trim()
  .min(1, { error: 'Invalid abbreviation' })
  .max(20, { error: 'Invalid abbreviation' });

function isPlainDate(value: string): boolean {
  try {
    Temporal.PlainDate.from(value, { overflow: 'reject' });
    return true;
  } catch {
    return false;
  }
}

/** An ISO calendar date, `YYYY-MM-DD`. */
export const IsoDate = z.iso
  .date({ error: 'Invalid date' })
  .refine(isPlainDate, { error: 'Invalid date' });

function isInstant(value: string): boolean {
  try {
    Temporal.Instant.from(value);
    return true;
  } catch {
    return false;
  }
}

/** An ISO instant with `Z` or an offset, such as `2026-09-01T04:00:00Z`. */
export const IsoInstant = z.iso
  .datetime({ offset: true, error: 'Invalid instant' })
  .refine(isInstant, {
    error: 'Invalid instant',
    when: ({ issues }) => issues.length === 0,
  });

const id = z.uuid({ error: 'Invalid ID' });

/** A patch of `shape` for the row named by `idKey`, with at least one other field. */
function patchOf<S extends z.ZodRawShape>(idKey: keyof S & string, shape: S) {
  return z
    .object(shape)
    .refine(
      (value) =>
        Object.entries(value).some(
          ([key, v]) => key !== idKey && v !== undefined,
        ),
      { error: 'Expected at least one field' },
    );
}

export const CreateEnsembleInput = z.object({
  name: EnsembleName,
  /** The org's first ensemble is the default whatever this says. */
  isDefault: z.boolean().optional(),
});
export type CreateEnsembleInput = z.infer<typeof CreateEnsembleInput>;

export const UpdateEnsembleInput = patchOf('ensembleId', {
  ensembleId: id,
  name: EnsembleName.optional(),
  /** `true` makes it the default, clearing the previous one. `false` on the default is refused. */
  isDefault: z.boolean().optional(),
});
export type UpdateEnsembleInput = z.infer<typeof UpdateEnsembleInput>;

const SortOrder = z.int({ error: 'Invalid sort order' }).min(0).max(100_000);

// Section commands compare these IDs directly with the lowercase UUIDs PostgreSQL returns.
const canonicalId = id.toLowerCase();

export const CreateSectionInput = z.object({
  ensembleId: canonicalId,
  name: SectionName,
  abbreviation: SectionAbbreviation.optional(),
  color: HexColor,
  /** Defaults to one past the last sibling. */
  sortOrder: SortOrder.optional(),
  parentSectionId: canonicalId.optional(),
});
export type CreateSectionInput = z.infer<typeof CreateSectionInput>;

export const UpdateSectionInput = patchOf('sectionId', {
  sectionId: canonicalId,
  name: SectionName.optional(),
  /** `null` clears it. */
  abbreviation: SectionAbbreviation.nullable().optional(),
  color: HexColor.optional(),
  sortOrder: SortOrder.optional(),
  /** `null` makes it a top-level section. */
  parentSectionId: canonicalId.nullable().optional(),
  /** `true` retires it now; `false` clears `retired_at`. */
  retired: z.boolean().optional(),
});
export type UpdateSectionInput = z.infer<typeof UpdateSectionInput>;

export const AssignSectionInput = z.object({
  orgPersonId: canonicalId,
  ensembleId: canonicalId,
  /** `null` only closes the current assignment. */
  sectionId: canonicalId.nullable(),
  /** Defaults to the command's instant. */
  at: IsoInstant.optional(),
});
export type AssignSectionInput = z.infer<typeof AssignSectionInput>;

export const CreateSeasonInput = z.object({
  name: SeasonName,
  /** The first day, in the org's time zone. */
  startsOn: IsoDate,
  /** The last day (inclusive). */
  endsOn: IsoDate,
});
export type CreateSeasonInput = z.infer<typeof CreateSeasonInput>;

export const UpdateSeasonInput = patchOf('seasonId', {
  seasonId: id,
  name: SeasonName.optional(),
  startsOn: IsoDate.optional(),
  endsOn: IsoDate.optional(),
});
export type UpdateSeasonInput = z.infer<typeof UpdateSeasonInput>;

/**
 * A closed `[from, to)` range of instants. It's assignable to `InstantRange` from `@tactus/db`, which
 * this package can't import.
 */
export interface ClosedInstantRange {
  from: Temporal.Instant;
  to: Temporal.Instant;
}

/**
 * An inclusive range of local dates, as instants in `timeZone`: from the start of `startsOn` to the
 * start of the day after `endsOn`, so `[from, to)`. A day that begins with a DST gap starts at its
 * first valid instant. The leave task and #35 reuse it for their own date ranges.
 */
export function dateRangeToInstants(
  range: { startsOn: Temporal.PlainDate; endsOn: Temporal.PlainDate },
  timeZone: string,
): ClosedInstantRange {
  return {
    from: range.startsOn.toZonedDateTime({ timeZone }).toInstant(),
    to: range.endsOn.add({ days: 1 }).toZonedDateTime({ timeZone }).toInstant(),
  };
}

/** A season's inclusive dates as instants in the org's time zone (X3). See `dateRangeToInstants()`. */
export const seasonRange: (
  season: { startsOn: Temporal.PlainDate; endsOn: Temporal.PlainDate },
  timeZone: string,
) => ClosedInstantRange = dateRangeToInstants;

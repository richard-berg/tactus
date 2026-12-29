import { Temporal } from '@tactus/clock';
import {
  ChoirGeniusRecords,
  CreateSeasonInput,
  IsoDate,
  seasonRange,
  type ClosedInstantRange,
  type ExternalKey,
} from '@tactus/domain';
import { z } from 'zod';
import {
  ImportError,
  subjectKey,
  type StageInput,
} from '../framework/index.ts';
import type { RosterBoard } from './people.ts';

// Must recur every year, including years with no February 29.
const start = z.strictObject({
  monthDay: z
    .string()
    .regex(/^\d\d-\d\d$/u)
    .refine((monthDay) => IsoDate.safeParse('2001-' + monthDay).success),
});
export const seasonStart = {
  kind: 'structure.season_start',
  proposal: start,
  value: start,
};
const season = CreateSeasonInput.strict().refine(
  (value) => value.startsOn <= value.endsOn,
  { error: 'Invalid season range' },
);
export const seasonReview = {
  kind: 'structure.season',
  proposal: season,
  value: season,
  valueSet: z.array(season).superRefine((values, ctx) => {
    const sorted = values
      .map((s, i) => ({ ...s, i }))
      .sort((a, b) => a.startsOn.localeCompare(b.startsOn));
    const names = new Map<string, number>();
    for (const [index, current] of sorted.entries()) {
      const previous = sorted[index - 1];
      const sameName = names.get(current.name);
      function reject(i: number) {
        ctx.addIssue({
          code: 'custom',
          message: 'Conflicting seasons',
          path: [i],
        });
      }
      if (sameName !== undefined) {
        reject(sameName);
        reject(current.i);
      }
      names.set(current.name, current.i);
      if (previous && previous.endsOn >= current.startsOn) {
        reject(previous.i);
        reject(current.i);
      }
    }
  }),
};

export interface MappedSeason extends CreateSeasonInput {
  key: ExternalKey;
  range: ClosedInstantRange;
}

export interface SeasonCalendar {
  seasons: MappedSeason[];
  boardSeasons: Map<string, MappedSeason>;
}

/** Both structure and taxonomy depend on the same reviewed calendar. */
export async function mapSeasons(
  input: StageInput,
  boards: RosterBoard[],
  sourceId: string,
): Promise<SeasonCalendar> {
  const calendar = { monthDay: '09-01' };
  const { monthDay } = input.decide(seasonStart, {
    subjectKey: subjectKey(sourceId, seasonStart.kind, 'default'),
    subject: calendar,
    proposal: calendar,
    defaultValue: calendar,
    blocking: false,
    sortKey: 'default',
  });
  const labels = new Map(
    boards.map((board) => [board.year, board.seasonLabel]),
  );
  const cg = input.sources.find((s) => s.connector === 'choirgenius');
  if (cg) {
    for await (const event of input.snapshot.read(
      cg.id,
      ChoirGeniusRecords,
      'choirgenius.event',
    )) {
      const year =
        Temporal.PlainDate.from(event.date).year -
        Number(event.date.slice(5) < monthDay);
      if (!labels.has(year)) {
        labels.set(
          year,
          String(year).padStart(4, '0') +
            '-' +
            String((year + 1) % 100).padStart(2, '0'),
        );
      }
    }
  }
  const seasons = new Map<number, MappedSeason>();
  const values: CreateSeasonInput[] = [];
  for (const [year, label] of [...labels].sort(([a], [b]) => a - b)) {
    const start = Temporal.PlainDate.from(
      String(year).padStart(4, '0') + '-' + monthDay,
    );
    const endsOn = start.add({ years: 1 }).subtract({ days: 1 });
    const dates = { startsOn: start.toString(), endsOn: endsOn.toString() };
    const fallback = { name: label, ...dates };
    const key = { sourceId, type: 'import.season', id: label };
    const value = input.decide(seasonReview, {
      subjectKey: subjectKey(sourceId, key.type, label),
      subject: dates,
      proposal: fallback,
      defaultValue: fallback,
      blocking: false,
      sortKey: dates.startsOn,
    });
    const range = seasonRange(
      {
        startsOn: Temporal.PlainDate.from(value.startsOn),
        endsOn: Temporal.PlainDate.from(value.endsOn),
      },
      input.org.timeZone,
    );
    seasons.set(year, { ...value, key, range });
    values.push(value);
  }
  if (!seasonReview.valueSet.safeParse(values).success)
    throw new ImportError('unexpected_response');
  const boardSeasons = new Map<string, MappedSeason>();
  for (const board of boards) {
    const season = seasons.get(board.year);
    if (season) boardSeasons.set(board.boardId, season);
  }
  return { seasons: [...seasons.values()], boardSeasons };
}

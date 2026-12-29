import { Temporal } from '@tactus/clock';
import { IsoDate, ProductionName, type ExternalKey } from '@tactus/domain';
import { z } from 'zod';
import type { PlannedWrite, StageInput } from '../framework/index.ts';
import { identityKey } from '../identity/index.ts';
import { required, type PeopleResult, type RosterBoard } from './people.ts';
import type { MappedEvent } from './schedule.ts';
import type { StructureResult } from './structure.ts';

export const productionReview = {
  kind: 'schedule.production',
  proposal: z.strictObject({
    title: z.string().min(1),
    startsOn: IsoDate,
    endsOn: IsoDate,
  }),
  value: z.strictObject({
    name: ProductionName,
    kind: z.enum(['cycle', 'one_off']),
    include: z.boolean(),
  }),
};

interface Candidate extends z.infer<typeof productionReview.proposal> {
  key: ExternalKey;
}

function mondayCycles(sourceId: string, boards: RosterBoard[]): Candidate[] {
  return boards.flatMap(({ boardId, cycles }) =>
    cycles.map((cycle) => ({
      key: {
        sourceId,
        type: 'monday.cycle',
        id: boardId + '/' + cycle.columnId,
      },
      title: cycle.title,
      startsOn: cycle.startsOn ?? cycle.endsOn,
      endsOn: cycle.endsOn,
    })),
  );
}

/** Events are in local date and time order, with source ID breaking ties.
 * Compare consecutive performances in the same reviewed season. */
function clusters(events: MappedEvent[]) {
  const list: Candidate[] = [];
  for (const { date, key, title, productionRole } of events) {
    if (productionRole !== 'performance') continue;
    const previous = list.at(-1);
    if (
      previous &&
      Temporal.PlainDate.from(previous.endsOn).until(date).days <= 7
    ) {
      previous.endsOn = date;
    } else {
      list.push({
        key: { ...key, type: 'cg.production' },
        title,
        startsOn: date,
        endsOn: date,
      });
    }
  }
  return list;
}

function defaultName({ title, startsOn, key }: Candidate) {
  const suffix =
    key.type === 'cg.production'
      ? ' ' +
        Temporal.PlainDate.from(startsOn).toLocaleString('en-US', {
          month: 'short',
          year: 'numeric',
        })
      : '';
  // Event titles can be longer than production names. Keep the full title in the proposal.
  const limit = ProductionName.maxLength;
  if (limit === null || title.length + suffix.length <= limit)
    return title + suffix;
  return (
    title
      .slice(0, limit - suffix.length)
      .toWellFormed()
      .trimEnd() + suffix
  );
}

function assignWindows(
  events: MappedEvent[],
  cycles: Candidate[],
  oneOffs: Candidate[],
  assignments: Map<string, ExternalKey>,
) {
  let index = 0;
  for (const { date, eventKey, productionRole } of events) {
    if (productionRole === 'standalone') continue;
    // One-offs take precedence on their dates and never advance the cycle boundary.
    const oneOff = oneOffs.find((p) => p.startsOn <= date && date <= p.endsOn);
    let cycle = cycles[index];
    while (cycle && cycle.endsOn < date) cycle = cycles[++index];
    const match = oneOff ?? cycle;
    if (match) assignments.set(eventKey, match.key);
  }
}

export function mapProductions(
  input: StageInput,
  events: ReadonlyMap<string, MappedEvent>,
  writes: PlannedWrite[],
) {
  const { ensemble, seasons, boardSeasons } =
    input.prior<StructureResult>('structure');
  const { boards } = input.prior<PeopleResult>('people');
  const monday = input.sources.find((s) => s.connector === 'monday');
  const boardsBySeason = Map.groupBy(boards, (board) =>
    required(boardSeasons.get(board.boardId)),
  );
  const assignments = new Map<string, ExternalKey>();
  const includedCycles = new Map<string, ExternalKey>();
  const today = input.importedAt
    .toZonedDateTimeISO(input.org.timeZone)
    .toPlainDate()
    .toString();
  // Match against the approved local ranges, including gaps. A gap or a
  // season with no productions leaves joining events unplaced.
  const calendar = seasons.toSorted((a, b) =>
    a.startsOn.localeCompare(b.startsOn),
  );
  let index = 0;
  const bySeason = Map.groupBy(events.values(), ({ date }) => {
    let season = calendar[index];
    while (season && season.endsOn < date) season = calendar[++index];
    return season && date >= season.startsOn ? season : undefined;
  });

  for (const season of calendar) {
    const seasonEvents = bySeason.get(season) ?? [];
    const sourceBoards = boardsBySeason.get(season);
    const candidates = sourceBoards
      ? mondayCycles(required(monday).id, sourceBoards)
      : clusters(seasonEvents);
    candidates.sort(
      (a, b) =>
        a.endsOn.localeCompare(b.endsOn) || a.key.id.localeCompare(b.key.id),
    );
    const cycles: Candidate[] = [];
    const oneOffs: Candidate[] = [];
    for (const candidate of candidates) {
      const { key, ...subject } = candidate;
      const { name, kind, include } = input.decide(productionReview, {
        subjectKey: identityKey(key),
        subject,
        proposal: subject,
        defaultValue: {
          name: defaultName(candidate),
          kind: 'cycle',
          include: true,
        },
        blocking: false,
        sortKey: subject.endsOn,
      });
      if (!include) continue;
      if (key.type === 'monday.cycle') includedCycles.set(key.id, key);
      (kind === 'cycle' ? cycles : oneOffs).push(candidate);
      writes.push({
        op: 'production.upsert',
        key,
        refs: { ensembleId: ensemble, seasonId: season.key },
        input: {
          name,
          state: subject.endsOn < today ? 'completed' : 'confirmed',
        },
      });
    }
    assignWindows(seasonEvents, cycles, oneOffs, assignments);
  }
  return {
    productionOf: (eventKey: string) => assignments.get(eventKey),
    cycleFor: (boardId: string, columnId: string) =>
      includedCycles.get(boardId + '/' + columnId),
  };
}

import { Temporal } from '@tactus/clock';
import {
  ProductionName,
  StorableImportJson,
  type ExternalKey,
} from '@tactus/domain';
import type { z } from 'zod';
import {
  ImportError,
  type PlannedWrite,
  type StageInput,
} from '../framework/index.ts';
import { identityKey } from '../identity/index.ts';
import { required, type PeopleResult, type RosterBoard } from './people.ts';
import { productionReview } from './schedule-reviews.ts';
import type { MappedEvent } from './schedule.ts';
import type { StructureResult } from './structure.ts';

interface Candidate extends Pick<
  z.infer<typeof productionReview.proposal>,
  'title' | 'startsOn' | 'endsOn'
> {
  key: ExternalKey;
}

interface ReviewedProduction extends Candidate {
  name: string;
  kind: z.infer<typeof productionReview.value>['kind'];
  events: MappedEvent[];
}

function mondayCycles(sourceId: string, boards: RosterBoard[]): Candidate[] {
  return boards.flatMap(({ boardId, cycles }) =>
    cycles.map((cycle) => {
      if (!StorableImportJson.safeParse(cycle).success)
        throw new ImportError('unexpected_response');
      return {
        key: {
          sourceId,
          type: 'monday.cycle',
          id: boardId + '/' + cycle.columnId,
        },
        title: cycle.title,
        startsOn: cycle.startsOn ?? cycle.endsOn,
        endsOn: cycle.endsOn,
      };
    }),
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
  productions: ReviewedProduction[],
) {
  const cycles = productions.filter((p) => p.kind === 'cycle');
  const oneOffs = productions.filter((p) => p.kind === 'one_off');
  let index = 0;
  for (const event of events) {
    if (event.productionRole === 'standalone') continue;
    const { date } = event;
    // One-offs take precedence on their dates and never advance the cycle boundary.
    const oneOff = oneOffs.find((p) => p.startsOn <= date && date <= p.endsOn);
    let cycle = cycles[index];
    while (cycle && cycle.endsOn < date) cycle = cycles[++index];
    const match = oneOff ?? cycle;
    match?.events.push(event);
  }
}

function hasEnded(
  { endsOn, events }: ReviewedProduction,
  importedAt: Temporal.Instant,
  today: string,
) {
  // A Monday column can supply a final date with no corresponding CG
  // performance. In that case the entire local date belongs to the cycle.
  const timedFinale = events.some(
    (e) =>
      e.date === endsOn &&
      e.productionRole === 'performance' &&
      !e.timing.allDay,
  );
  if (!timedFinale && endsOn >= today) return false;
  // The window uses local start dates. Its assigned events can run past
  // midnight, including an earlier performance that outlasts the last one.
  return events.every(({ timing }) =>
    timing.allDay
      ? timing.endDate < today
      : Temporal.Instant.compare(timing.endsAt, importedAt) <= 0,
  );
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
    // Apply the current choices before projecting events. Only the source
    // dates and title identify the question, so a new rehearsal doesn't
    // discard a saved production choice on replay.
    const reviews = candidates.map((candidate) => {
      const { key, ...subject } = candidate;
      const subjectKey = identityKey(key);
      const defaultValue = {
        name: defaultName(candidate),
        kind: 'cycle' as const,
        include: true,
      };
      const { name, kind, include } =
        input.savedDecision?.(productionReview, subjectKey, subject) ??
        defaultValue;
      const production: ReviewedProduction = {
        ...candidate,
        name,
        kind,
        events: [],
      };
      return { subject, subjectKey, defaultValue, production, include };
    });
    assignWindows(
      seasonEvents,
      reviews.filter((r) => r.include).map((r) => r.production),
    );
    for (const {
      subject,
      subjectKey,
      defaultValue,
      production,
      include,
    } of reviews) {
      const { key, name } = production;
      input.decide(productionReview, {
        subjectKey,
        subject,
        proposal: {
          ...subject,
          season: season.name,
          source: key.type === 'monday.cycle' ? 'monday' : 'choirgenius',
          events: production.events.map(
            ({ date, title, eventTypeName, weight }) => ({
              date,
              title,
              type: eventTypeName,
              weight,
            }),
          ),
        },
        defaultValue,
        blocking: false,
        sortKey: subject.endsOn,
      });
      if (!include) continue;
      if (key.type === 'monday.cycle') includedCycles.set(key.id, key);
      for (const event of production.events)
        assignments.set(event.eventKey, key);
      writes.push({
        op: 'production.upsert',
        key,
        refs: { ensembleId: ensemble, seasonId: season.key },
        input: {
          name,
          state: hasEnded(production, input.importedAt, today)
            ? 'completed'
            : 'confirmed',
        },
      });
    }
  }
  return {
    productionOf: (eventKey: string) => assignments.get(eventKey),
    cycleFor: (boardId: string, columnId: string) =>
      includedCycles.get(boardId + '/' + columnId),
  };
}

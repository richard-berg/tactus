import { Temporal } from '@tactus/clock';
import {
  ChoirGeniusEventType,
  ChoirGeniusRecords,
  CreateEventTypeInput,
  effectiveWeight,
  EventTitle,
  EventTypeName,
  PROFILE_PRESETS,
  StorableImportJson,
  Weight,
  type ChoirGeniusEvent,
  type EventTiming,
  type ExternalKey,
  type InvitationMode,
} from '@tactus/domain';
import { z } from 'zod';
import {
  defineStage,
  ImportError,
  subjectKey,
  type PlannedWrite,
  type StageInput,
} from '../framework/index.ts';
import { identityKey } from '../identity/index.ts';
import { required } from './people.ts';
import { mapProductions, productionReview } from './productions.ts';

const typeChoice = CreateEventTypeInput.omit({
  defaultInvitationMode: true,
})
  .extend({
    productionRole: z.enum(['performance', 'rehearsal', 'standalone']),
  })
  .strict();
type ProductionRole = z.infer<typeof typeChoice>['productionRole'];

const eventTypeReview = {
  kind: 'schedule.event_type',
  proposal: ChoirGeniusEventType.extend({
    name: ChoirGeniusEventType.shape.name.nullable(),
    conflictingTarget: typeChoice.optional(),
  }),
  value: typeChoice,
};
const weightRules = {
  kind: 'schedule.weight_rules',
  proposal: z.strictObject({ preset: z.enum(PROFILE_PRESETS) }),
  value: z.strictObject({
    rules: z.array(
      z.strictObject({
        titleContains: z.string().trim().normalize('NFC').min(1).max(200),
        weight: z.number().refine((n) => Weight.safeParse(n).success),
      }),
    ),
  }),
};
const unplaced = {
  kind: 'schedule.unplaced_events',
  proposal: z.strictObject({ count: z.int().nonnegative() }),
  value: z.strictObject({ action: z.literal('standalone') }),
};

// The six generated event types retain the synthetic palette and invitation modes.
const defaults = new Map<string, [ProductionRole, string, InvitationMode]>([
  ['rehearsal', ['rehearsal', '#2f7ea8', 'rsvp']],
  ['concert', ['performance', '#b03a5b', 'must_attend']],
  ['gig', ['performance', '#c77d1a', 'may_apply']],
  ['social event', ['standalone', '#3d8b5f', 'rsvp']],
  ['meeting', ['standalone', '#6b6b6b', 'calendar_only']],
  ['board dates', ['standalone', '#4a4a8a', 'calendar_only']],
  ['public workshop', ['standalone', '#367a7d', 'calendar_only']],
]);

function mapTypes(
  input: StageInput,
  sourceId: string,
  names: Map<string, string | null>,
  writes: PlannedWrite[],
) {
  const types = new Map<
    string,
    {
      key: ExternalKey;
      productionRole: ProductionRole;
      tracksAttendance: boolean;
      defaultWeight: string;
    }
  >();
  const rows = [...names.keys()].sort().map((typeId) => {
    const name = required(names.get(typeId));
    const key = { sourceId, type: 'cg.event_type', id: typeId };
    const id = identityKey(key);
    const known = defaults.get(name?.toLowerCase() ?? '');
    const [productionRole, color, defaultInvitationMode] = known ?? [
      'standalone',
      '#6b6b6b',
      'calendar_only',
    ];
    const label = name ?? 'Event type ' + typeId;
    const fallback = {
      name: label
        .slice(0, EventTypeName.maxLength ?? undefined)
        .toWellFormed()
        .trimEnd(),
      color,
      tracksAttendance: productionRole !== 'standalone',
      defaultWeight: '1.00',
      productionRole,
    };
    const selected =
      input.savedDecision?.(eventTypeReview, id, name) ?? fallback;
    return {
      typeId,
      name,
      key,
      id,
      known,
      defaultInvitationMode,
      fallback,
      selected,
    };
  });
  // An existing rename may collide with a newly discovered CG type.
  const byName = Map.groupBy(rows, (row) => row.selected.name);
  for (const {
    typeId,
    name,
    key,
    id,
    known,
    defaultInvitationMode,
    fallback,
    selected,
  } of rows) {
    const reopen = byName.get(selected.name)?.length !== 1;
    const { productionRole, ...fields } = input.decide(eventTypeReview, {
      subjectKey: id,
      subject: name,
      proposal: {
        typeId,
        name,
        ...(reopen && { conflictingTarget: selected }),
      },
      defaultValue: fallback,
      blocking: !known,
      reopen,
      sortKey: typeId,
    });
    types.set(typeId, {
      key,
      productionRole,
      tracksAttendance: fields.tracksAttendance,
      defaultWeight: fields.defaultWeight,
    });
    writes.push({
      op: 'event_type.upsert',
      key,
      input: { ...fields, defaultInvitationMode },
    });
  }
  return types;
}

function eventTiming(event: ChoirGeniusEvent, timeZone: string): EventTiming {
  const { startsAt, endsAt, date } = event;
  if (event.allDay || (!startsAt && !endsAt))
    return { allDay: true, startDate: date, endDate: date, timeZone };
  if (!startsAt || !endsAt || startsAt.slice(0, 10) !== date)
    throw new ImportError('unexpected_response');
  const instant = (wall: string) =>
    Temporal.PlainDateTime.from(wall).toZonedDateTime(timeZone).toInstant();
  const from = instant(startsAt);
  const to = instant(endsAt);
  if (Temporal.Instant.compare(from, to) >= 0)
    throw new ImportError('unexpected_response');
  return {
    allDay: false,
    startsAt: from.toString(),
    endsAt: to.toString(),
    timeZone,
  };
}

export interface MappedEvent extends ChoirGeniusEvent {
  key: ExternalKey;
  eventTypeKey: ExternalKey;
  productionRole: ProductionRole;
  timing: EventTiming;
  weightOverride: string | null;
  weight: string;
  tracksAttendance: boolean;
  /** Effective status for attendance. Leave the source flag alone on schedule writes. */
  isCancelled: boolean;
}

export interface ScheduleResult {
  events: ReadonlyMap<string, MappedEvent>;
  productionOf(eventKey: string): ExternalKey | undefined;
  cycleFor(boardId: string, columnId: string): ExternalKey | undefined;
}

async function mapEvents(
  input: StageInput,
  sourceId: string,
  writes: PlannedWrite[],
) {
  const names = new Map<string, string | null>();
  for await (const type of input.snapshot.read(
    sourceId,
    ChoirGeniusRecords,
    'choirgenius.event_type',
  )) {
    if (
      names.has(type.typeId) ||
      !StorableImportJson.safeParse(type.name).success
    )
      throw new ImportError('unexpected_response');
    names.set(type.typeId, type.name);
  }
  const records = [];
  for await (const event of input.snapshot.read(
    sourceId,
    ChoirGeniusRecords,
    'choirgenius.event',
  )) {
    if (
      !EventTitle.safeParse(event.title).success ||
      !StorableImportJson.safeParse(event.title).success
    )
      throw new ImportError('unexpected_response');
    // The event listing can refer to a type missing from both grid filters.
    if (!names.has(event.typeId)) names.set(event.typeId, null);
    records.push(event);
  }
  const types = mapTypes(input, sourceId, names, writes);
  const { rules } = input.decide(weightRules, {
    subjectKey: subjectKey(sourceId, weightRules.kind, 'default'),
    subject: input.preset,
    proposal: { preset: input.preset },
    defaultValue: {
      rules:
        input.preset === 'cantori'
          ? [{ titleContains: 'retreat', weight: 2 }]
          : [],
    },
    blocking: false,
    sortKey: 'default',
  });
  const overrides = rules.map(({ titleContains, weight }) => ({
    text: titleContains.toLowerCase(),
    weight: Weight.parse(weight),
  }));
  records.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      (a.startsAt ?? '').localeCompare(b.startsAt ?? '') ||
      a.eventKey.localeCompare(b.eventKey),
  );
  const events = new Map<string, MappedEvent>();
  for (const event of records) {
    const { eventKey, typeId, title } = event;
    if (events.has(eventKey)) throw new ImportError('unexpected_response');
    const type = required(types.get(typeId));
    const lower = title.toLowerCase();
    const weightOverride =
      overrides.find(({ text }) => lower.includes(text))?.weight ?? null;
    const key = { sourceId, type: 'cg.event', id: eventKey };
    events.set(eventKey, {
      ...event,
      key,
      isCancelled:
        event.cancelled ?? input.refs.get(key)?.eventCancelled ?? false,
      eventTypeKey: type.key,
      productionRole: type.productionRole,
      tracksAttendance: type.tracksAttendance,
      timing: eventTiming(event, input.org.timeZone),
      weightOverride,
      weight: effectiveWeight({ weightOverride }, type),
    });
  }
  return events;
}

export const scheduleStage = defineStage({
  name: 'schedule',
  after: ['structure'],
  kinds: [eventTypeReview, productionReview, weightRules, unplaced],
  async run(input) {
    const writes: PlannedWrite[] = [];
    const cg = input.sources.find(
      (source) => source.connector === 'choirgenius',
    );
    const events = cg
      ? await mapEvents(input, cg.id, writes)
      : new Map<string, MappedEvent>();
    const { productionOf, cycleFor } = mapProductions(input, events, writes);
    let count = 0;
    for (const event of events.values()) {
      const {
        key,
        eventTypeKey,
        eventKey,
        title,
        timing,
        weightOverride,
        cancelled,
      } = event;
      const productionId = productionOf(eventKey);
      if (!productionId && event.productionRole !== 'standalone') count++;
      writes.push({
        op: 'event.upsert',
        key,
        input: {
          title,
          timing,
          weightOverride,
          ...(cancelled !== undefined && {
            status: cancelled ? 'cancelled' : 'scheduled',
          }),
        },
        refs: {
          eventTypeId: eventTypeKey,
          ...(productionId && { productionId }),
        },
      });
    }
    if (cg)
      input.decide(unplaced, {
        subjectKey: subjectKey(cg.id, unplaced.kind, 'default'),
        subject: { count },
        proposal: { count },
        defaultValue: { action: 'standalone' },
        blocking: false,
        sortKey: 'default',
      });
    return {
      writes,
      data: { events, productionOf, cycleFor } satisfies ScheduleResult,
    };
  },
});

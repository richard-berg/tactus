import {
  HexColor,
  type ExternalKey,
  type RosterCategory,
} from '@tactus/domain';
import type { z } from 'zod';
import {
  defineStage,
  fingerprint,
  subjectKey,
  type PlannedWrite,
  type StageInput,
} from '../framework/index.ts';
import { identityKey } from '../identity/index.ts';
import {
  partialOverride,
  statusLabel,
  unresolvedRow,
} from './attendance-reviews.ts';
import { catalogKey } from './facts.ts';
import { mapGrids, type PersonGrid } from './grids.ts';
import { required, type PeopleResult } from './people.ts';
import type { ScheduleResult } from './schedule.ts';

const defaults = new Map<string, [RosterCategory, string]>([
  ['Yes', ['on_roster', '#3d8b5f']],
  ['Partial', ['on_roster', '#c77d1a']],
  ['Maybe', ['candidate', '#2f7ea8']],
  ['No', ['off_roster', '#6b6b6b']],
]);

interface Entry {
  productionId: ExternalKey;
  labels: Set<string>;
  from: string;
}

function candidates(
  { boards, people }: PeopleResult,
  schedule: ScheduleResult,
) {
  const catalog = new Map<string, string | null>();
  // Only cycle columns describe a roster. Prefer the latest board's colors and order.
  for (const board of boards.toReversed()) {
    const cycles = new Set(board.cycles.map((c) => c.columnId));
    for (const column of board.statusColumns) {
      if (!cycles.has(column.columnId)) continue;
      const labels = column.labels.toSorted(
        (a, b) =>
          (a.position ?? Infinity) - (b.position ?? Infinity) ||
          a.index - b.index,
      );
      for (const { label, color } of labels)
        if (!catalog.has(label))
          catalog.set(label, HexColor.safeParse(color).data ?? null);
    }
  }
  const entries = people.map(({ cluster, bySeason }) => {
    const productions = new Map<string, Entry>();
    for (const [season, rows] of bySeason) {
      for (const { boardId, cycleStatuses } of rows) {
        for (const { columnId, label } of cycleStatuses) {
          if (!label) continue;
          const productionId = schedule.cycleFor(boardId, columnId);
          if (!productionId) continue;
          if (!catalog.has(label)) catalog.set(label, null);
          const key = identityKey(productionId);
          const entry = productions.get(key) ?? {
            productionId,
            labels: new Set<string>(),
            from: season.range.from.toString(),
          };
          entry.labels.add(label);
          productions.set(key, entry);
        }
      }
    }
    return { cluster, productions };
  });
  return { catalog, entries };
}

type Choice = z.infer<typeof statusLabel.value>;
function mapStates(
  input: StageInput,
  sourceId: string,
  { catalog, entries }: ReturnType<typeof candidates>,
  writes: PlannedWrite[],
) {
  const choices = new Map<string, Choice>();
  const labels = [...catalog].map(([label, color]) => {
    const key = catalogKey(sourceId, 'monday.status_label', label);
    const id = identityKey(key);
    const standard = defaults.get(label);
    const fallback: Choice = standard
      ? {
          action: 'state',
          name: label,
          category: standard[0],
          color: color ?? standard[1],
        }
      : { action: 'none' };
    const selected = input.savedDecision?.(statusLabel, id, label) ?? fallback;
    choices.set(label, selected);
    return { label, color, key, id, fallback };
  });
  // Merged Monday items can repeat a cycle. Reopen contradictory choices
  // before an overlap or a duplicate definition reaches the database.
  const conflicts = new Map<string, 'duplicate_name' | 'multiple_states'>();
  const names = new Map<string, string>();
  for (const [label, choice] of choices) {
    if (choice.action === 'none') continue;
    const other = names.get(choice.name);
    if (other) {
      conflicts.set(label, 'duplicate_name');
      conflicts.set(other, 'duplicate_name');
    }
    names.set(choice.name, label);
  }
  for (const { productions } of entries) {
    for (const entry of productions.values()) {
      const active = [...entry.labels].filter(
        (l) => choices.get(l)?.action === 'state',
      );
      if (active.length > 1)
        for (const label of active) conflicts.set(label, 'multiple_states');
    }
  }

  const states = new Map<
    string,
    { key: ExternalKey; category: RosterCategory }
  >();
  for (const [index, { label, color, key, id, fallback }] of labels.entries()) {
    const conflict = conflicts.get(label);
    const selected = input.decide(statusLabel, {
      subjectKey: id,
      subject: label,
      proposal: { label, color, ...(conflict && { conflict }) },
      defaultValue: fallback,
      blocking: fallback.action === 'none',
      reopen: conflict !== undefined,
      sortKey: String(index).padStart(6, '0'),
    });
    if (selected.action === 'none') continue;
    const { name, category } = selected;
    states.set(label, { key, category });
    writes.push({
      op: 'roster_state_def.upsert',
      key,
      input: { name, category, color: selected.color, sortOrder: index + 1 },
    });
  }
  return states;
}

function factKey(
  kind: 'roster' | 'override',
  person: ExternalKey,
  target: ExternalKey,
) {
  const id = [
    kind,
    identityKey(person),
    kind === 'roster' ? identityKey(target) : target.id,
  ].join('/');
  return {
    sourceId: target.sourceId,
    type: 'import.fact',
    id: id.length > 512 ? fingerprint(id) : id,
  };
}

export const rostersStage = defineStage({
  name: 'rosters',
  after: ['schedule'],
  kinds: [statusLabel, partialOverride, unresolvedRow],
  async run(input) {
    const schedule = input.prior<ScheduleResult>('schedule');
    const cg = input.sources.find((s) => s.connector === 'choirgenius');
    const monday = input.sources.find((s) => s.connector === 'monday');
    const data = cg
      ? await mapGrids(input, cg.id, schedule)
      : new Map<string, PersonGrid>();
    const writes: PlannedWrite[] = [];
    if (!monday) return { writes, data };

    const roster = candidates(input.prior<PeopleResult>('people'), schedule);
    const states = mapStates(input, monday.id, roster, writes);
    const rule = { enabled: true, label: 'Partial' };
    const { enabled, label } = input.decide(partialOverride, {
      subjectKey: subjectKey(monday.id, partialOverride.kind, 'default'),
      subject: rule,
      proposal: rule,
      defaultValue: rule,
      blocking: false,
      sortKey: 'default',
    });
    for (const { cluster, productions } of roster.entries) {
      const orgPersonId = cluster.primaryKey;
      const partial = new Set<string>();
      for (const [key, { productionId, labels, from }] of productions) {
        const selected = [...labels].filter((l) => states.has(l));
        if (selected.length !== 1) continue;
        const source = required(selected[0]);
        const state = required(states.get(source));
        writes.push({
          op: 'roster_entry.record',
          key: factKey('roster', orgPersonId, productionId),
          input: { validDuring: { from, to: null } },
          refs: { orgPersonId, productionId, rosterStateDefId: state.key },
        });
        if (enabled && label === source && state.category === 'on_roster')
          partial.add(key);
      }
      const grid = data.get(cluster.clusterId);
      if (!grid || partial.size === 0) continue;
      for (const [eventKey, forecast] of grid.forecast) {
        if (forecast !== '0') continue;
        const event = required(schedule.events.get(eventKey));
        if (event.productionRole !== 'performance') continue;
        const production = schedule.productionOf(eventKey);
        if (!production || !partial.has(identityKey(production))) continue;
        writes.push({
          op: 'roster_override.upsert',
          key: factKey('override', orgPersonId, event.key),
          input: { category: 'off_roster' },
          refs: { orgPersonId, eventId: event.key },
        });
      }
    }
    return { writes, data };
  },
});

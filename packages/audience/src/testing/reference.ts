import { Temporal } from '@tactus/clock';
import type { schema } from '@tactus/db';
import { absencePoints, weightedCredit } from '@tactus/domain';
import {
  AudienceError,
  type EvaluationTime,
  type InstantRange,
  type ResolvedAudience,
  type ResolvedExpr,
  type ResolvedTime,
} from '../types.ts';

type WorldTable =
  | 'orgPerson'
  | 'section'
  | 'sectionAssignment'
  | 'groupMembership'
  | 'positionHolder'
  | 'roleAssignment'
  | 'production'
  | 'event'
  | 'eventType'
  | 'rosterEntry'
  | 'rosterStateDef'
  | 'rosterEventOverride'
  | 'productionSectionOverride'
  | 'rsvp'
  | 'attendance'
  | 'attendanceValueDef'
  | 'audition'
  | 'auditionStageDef'
  | 'customFieldDef';

type Row<K extends WorldTable> = (typeof schema)[K]['$inferSelect'];

export type AudienceWorld = {
  orgId: string;
  absenceRounding: 'floor' | 'none';
  anchor: Temporal.Instant;
  timeZone: string;
  seasonStarts: Temporal.PlainDate[];
  tables: { [K in WorldTable]: readonly Row<K>[] };
};

type NodeOf<K extends ResolvedExpr['kind']> = Extract<
  ResolvedExpr,
  { kind: K }
>;
type Score = NodeOf<'attendanceScore'>;
type Fact = {
  production: Row<'production'>;
  anchor: Row<'event'>;
  span: InstantRange;
};

function cmp(a: Temporal.Instant, b: Temporal.Instant): number {
  return Temporal.Instant.compare(a, b);
}

function contains(range: InstantRange | null, at: Temporal.Instant): boolean {
  return (
    range !== null &&
    cmp(range.from, at) <= 0 &&
    (range.to === null || cmp(at, range.to) < 0)
  );
}

function overlaps(a: InstantRange, b: InstantRange | null): boolean {
  return (
    b !== null &&
    (a.to === null || cmp(b.from, a.to) < 0) &&
    (b.to === null || cmp(a.from, b.to) < 0)
  );
}

function instant(time: EvaluationTime, fact?: Fact): Temporal.Instant {
  if (time.kind === 'instant') return time.at;
  if (!fact) throw new AudienceError('invalidTree');
  return fact.anchor.startsAt;
}

function active(range: InstantRange, time: ResolvedTime, fact?: Fact): boolean {
  return time.kind === 'range'
    ? overlaps(range, time.range)
    : contains(range, instant(time, fact));
}

function compare(op: Score['op'], difference: number | bigint): boolean {
  switch (op) {
    case 'lt':
      return difference < 0;
    case 'lte':
      return difference <= 0;
    case 'eq':
      return difference === 0 || difference === 0n;
    case 'gte':
      return difference >= 0;
    case 'gt':
      return difference > 0;
  }
}

// Credit has three decimal places and weight has two.
const SCALE = 100_000n;

function units(value: string): bigint {
  const [whole = '0', fraction = ''] = value.split('.');
  return BigInt(whole + fraction.padEnd(5, '0'));
}

function compareScore(
  node: Score,
  total: bigint,
  denominator: bigint,
): boolean {
  if (denominator === 0n) return false;
  const [mantissa = '0', exponent = '0'] = String(node.n).split('e');
  const [whole = '0', fraction = ''] = mantissa.split('.');
  const power = fraction.length - Number(exponent);
  const numerator =
    BigInt(whole + fraction) * 10n ** BigInt(Math.max(0, -power));
  const divisor = 10n ** BigInt(Math.max(0, power));
  return compare(node.op, total * divisor - numerator * denominator);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringList(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.every((item: unknown) => typeof item === 'string')
  );
}

function customMatches(node: NodeOf<'customField'>, custom: unknown): boolean {
  const { key, test, type } = node;
  const value =
    isRecord(custom) && Object.hasOwn(custom, key) ? custom[key] : undefined;
  const set =
    value !== undefined &&
    value !== null &&
    value !== '' &&
    (!Array.isArray(value) || value.length > 0);

  if (test.op === 'isSet') return set;
  if (test.op === 'isNotSet') return !set;
  if (!set) return false;

  switch (test.op) {
    case 'eq':
    case 'neq':
      if (typeof value !== typeof test.value) return false;
      return test.op === 'eq' ? value === test.value : value !== test.value;
    case 'contains':
      return (
        typeof value === 'string' &&
        value.toLowerCase().includes(test.value.toLowerCase())
      );
    case 'in':
      return typeof value === 'string' && test.values.includes(value);
    case 'hasAny':
    case 'hasAll':
      if (!isStringList(value)) return false;
      return test.op === 'hasAny'
        ? test.values.some((item) => value.includes(item))
        : test.values.every((item) => value.includes(item));
    case 'lt':
    case 'lte':
    case 'gt':
    case 'gte':
      if (
        type === 'number' &&
        typeof value === 'number' &&
        typeof test.value === 'number'
      ) {
        return compare(test.op, value - test.value);
      }
      if (
        type !== 'date' ||
        typeof value !== 'string' ||
        typeof test.value !== 'string'
      )
        return false;
      try {
        return compare(test.op, Temporal.PlainDate.compare(value, test.value));
      } catch {
        return false;
      }
    default:
      return false;
  }
}

function index<T extends { id: string }>(rows: readonly T[]) {
  const entries = new Map(rows.map((row) => [row.id, row]));
  return (id: string): T => {
    const row = entries.get(id);
    if (!row) throw new AudienceError('unknownReference');
    return row;
  };
}

function schedule(
  productions: readonly Row<'production'>[],
  events: readonly Row<'event'>[],
) {
  return productions.map((production) => {
    const all = events
      .filter((e) => e.productionId === production.id)
      .sort(
        (a, b) =>
          cmp(a.startsAt, b.startsAt) ||
          (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      );
    const eligible = all.filter((e) => e.status !== 'cancelled');
    const anchor = eligible.at(-1);
    const first = all[0];
    let fact: Fact | undefined;
    if (first && anchor && production.state !== 'cancelled') {
      const to = all.reduce(
        (end, e) => (cmp(e.endsAt, end) > 0 ? e.endsAt : end),
        first.endsAt,
      );
      fact = { production, anchor, span: { from: first.startsAt, to } };
    }
    return { production, events: eligible, fact };
  });
}

// Resolution has already bound now, subject references and group-local times.
export const referenceEvaluate: (
  resolved: ResolvedAudience,
  world: AudienceWorld,
  now: Temporal.Instant,
) => string[] = (resolved, world) => {
  const t = world.tables;
  const local = <T extends { orgId: string }>(rows: readonly T[]) =>
    rows.filter((row) => row.orgId === world.orgId);

  const byPerson = <T extends { orgId: string; orgPersonId: string }>(
    rows: readonly T[],
  ) => {
    const groups = new Map<string, T[]>();
    for (const row of local(rows)) {
      const group = groups.get(row.orgPersonId);
      if (group) group.push(row);
      else groups.set(row.orgPersonId, [row]);
    }
    return (id: string): readonly T[] => groups.get(id) ?? [];
  };

  const section = index(local(t.section));
  const eventType = index(local(t.eventType));
  const rosterState = index(local(t.rosterStateDef));
  const attendanceValue = index(local(t.attendanceValueDef));
  const auditionStage = index(local(t.auditionStageDef));
  const field = index(local(t.customFieldDef));
  const productions = schedule(local(t.production), local(t.event));

  const assignments = byPerson(t.sectionAssignment);
  const memberships = byPerson(t.groupMembership);
  const positions = byPerson(t.positionHolder);
  const roles = byPerson(t.roleAssignment);
  const entries = byPerson(t.rosterEntry);
  const rosterOverrides = byPerson(t.rosterEventOverride);
  const sectionOverrides = byPerson(t.productionSectionOverride);
  const answers = byPerson(t.rsvp);
  const marks = byPerson(t.attendance);
  const auditions = byPerson(t.audition);

  function descendant(id: string, ancestor: string): boolean {
    let current: string | null = id;
    while (current !== null) {
      if (current === ancestor) return true;
      current = section(current).parentSectionId;
    }
    return false;
  }

  function matchesPerson(person: Row<'orgPerson'>): boolean {
    const { id } = person;
    const sections = assignments(id);
    const roster = entries(id);
    const overrides = rosterOverrides(id);
    const rsvps = answers(id);
    const attendance = marks(id);

    function onRoster(event: Row<'event'>): boolean {
      const override = overrides.find((r) => r.eventId === event.id);
      if (override) return override.category === 'on_roster';
      return roster.some(
        (r) =>
          r.productionId === event.productionId &&
          contains(r.validDuring, event.startsAt) &&
          rosterState(r.rosterStateDefId).category === 'on_roster',
      );
    }

    function effectiveSection(fact: Fact): string | undefined {
      const { production, anchor, span } = fact;
      const override = sectionOverrides(id).find(
        (r) => r.productionId === production.id,
      );
      if (override) return override.sectionId;

      let latest: Row<'sectionAssignment'> | undefined;
      for (const row of sections) {
        if (row.ensembleId !== production.ensembleId) continue;
        if (contains(row.validDuring, anchor.startsAt)) return row.sectionId;
        if (
          overlaps(row.validDuring, span) &&
          (!latest || cmp(row.validDuring.from, latest.validDuring.from) > 0)
        ) {
          latest = row;
        }
      }
      return latest?.sectionId;
    }

    function visibleMark(eventId: string, at: Temporal.Instant) {
      const mark = attendance.find(
        (r) => r.eventId === eventId && cmp(r.recordedAt, at) <= 0,
      );
      return mark ? attendanceValue(mark.attendanceValueDefId) : undefined;
    }

    function response(
      node: NodeOf<'rsvp' | 'notResponded'>,
      at: Temporal.Instant,
    ): boolean {
      const { target } = node;
      function matchesEvent(eventId: string): boolean {
        const answer = rsvps.find(
          (r) =>
            r.eventId === eventId &&
            (r.source === 'import' || cmp(r.recordedAt, at) <= 0),
        );
        if (node.kind === 'notResponded') return answer === undefined;
        return (
          answer !== undefined &&
          node.values.some((value) => value === answer.value)
        );
      }

      if ('event' in target) return matchesEvent(target.event);
      const item = productions.find(
        (p) => p.production.id === target.production,
      );
      if (!item) return false;
      const events = item.events.filter((event) => {
        const mode =
          event.invitationModeOverride ??
          item.production.invitationModeOverride ??
          eventType(event.eventTypeId).defaultInvitationMode;
        return (
          mode !== 'calendar_only' &&
          (!target.upcoming || cmp(event.startsAt, at) > 0)
        );
      });
      return (
        events.length > 0 &&
        (target.match === 'all'
          ? events.every((e) => matchesEvent(e.id))
          : events.some((e) => matchesEvent(e.id)))
      );
    }

    function score(node: Score, at: Temporal.Instant): boolean {
      const { scope, measure } = node;
      let total = 0n;
      let weights = 0n;

      for (const { production, events } of productions) {
        if (scope === null) break;
        if ('kind' in scope && scope.production !== production.id) continue;
        for (const event of events) {
          if (cmp(event.startsAt, at) > 0) continue;
          if (!('kind' in scope) && !contains(scope, event.startsAt)) continue;
          const type = eventType(event.eventTypeId);
          if (!type.tracksAttendance) continue;
          if (
            production.state === 'cancelled' &&
            (production.cancelledAt === null ||
              cmp(event.startsAt, production.cancelledAt) >= 0)
          )
            continue;

          const mark = visibleMark(event.id, at);
          if (!mark && (cmp(event.endsAt, at) > 0 || !onRoster(event)))
            continue;
          const credit = mark ? mark.credit : '0';
          if (credit === null) continue;
          const weight = event.weightOverride ?? type.defaultWeight;

          if (measure === 'absencePoints') {
            total += units(
              absencePoints({
                credit,
                weight,
                rounding: world.absenceRounding,
              }),
            );
          } else {
            const effective = node.weighted === false ? '1' : weight;
            total += units(
              weightedCredit({ credit, weight: effective }) ?? '0',
            );
            weights += units(effective);
          }
        }
      }
      return compareScore(node, total, measure === 'rate' ? weights : SCALE);
    }

    function matches(node: ResolvedExpr, fact?: Fact): boolean {
      switch (node.kind) {
        case 'and':
          return node.of.every((child) => matches(child, fact));
        case 'or':
          return node.of.some((child) => matches(child, fact));
        case 'not':
          return !matches(node.of, fact);
        case 'people':
          return node.ids.includes(id);
        case 'inSection': {
          if (node.at.kind === 'atFact') {
            if (!fact) throw new AudienceError('invalidTree');
            const current = effectiveSection(fact);
            return current !== undefined && descendant(current, node.section);
          }
          return sections.some(
            (r) =>
              active(r.validDuring, node.at, fact) &&
              descendant(r.sectionId, node.section),
          );
        }
        case 'inGroup':
          if ('expanded' in node) return matches(node.expanded, fact);
          return memberships(id).some(
            (r) =>
              r.groupId === node.group && active(r.validDuring, node.at, fact),
          );
        case 'holdsPosition':
          return positions(id).some(
            (r) =>
              r.positionId === node.position &&
              active(r.validDuring, node.at, fact),
          );
        case 'hasRole':
          return roles(id).some(
            (r) => r.role === node.role && active(r.validDuring, node.at, fact),
          );
        case 'roster':
          return roster.some(
            (r) =>
              r.productionId === node.production &&
              active(r.validDuring, node.at, fact) &&
              ('stateDef' in node.state
                ? r.rosterStateDefId === node.state.stateDef
                : rosterState(r.rosterStateDefId).category ===
                  node.state.category),
          );
        case 'rsvp':
        case 'notResponded':
          return response(node, instant(node.evalAt, fact));
        case 'attended': {
          const value = visibleMark(node.event, instant(node.evalAt, fact));
          if (!value) return false;
          return 'categories' in node.values
            ? node.values.categories.some(
                (category) => category === value.category,
              )
            : node.values.valueDefs.includes(value.id);
        }
        case 'attendanceScore':
          return score(node, instant(node.evalAt, fact));
        case 'auditionStage':
          return auditions(id).some(
            (r) =>
              (node.season === undefined || r.seasonId === node.season) &&
              auditionStage(r.auditionStageDefId).category === node.category,
          );
        case 'customField': {
          const def = field(node.field);
          if (def.dataClass === 'sensitive')
            throw new AudienceError('sensitiveField');
          if (
            def.entity !== 'org_person' ||
            def.key !== node.key ||
            def.type !== node.type
          )
            throw new AudienceError('invalidTree');
          return customMatches(node, person.custom);
        }
        case 'performed': {
          const at = instant(node.evalAt, fact);
          let count = 0;
          for (const { fact: candidate } of productions) {
            if (!candidate) continue;
            const { anchor } = candidate;
            if (
              cmp(anchor.startsAt, at) > 0 ||
              !contains(node.within, anchor.startsAt) ||
              !onRoster(anchor)
            )
              continue;
            if (!node.where || matches(node.where, candidate)) count++;
          }
          return compare(node.op, count - node.n);
        }
      }
    }

    return matches(resolved.root);
  }

  return local(t.orgPerson)
    .filter(matchesPerson)
    .map((p) => p.id)
    .sort();
};

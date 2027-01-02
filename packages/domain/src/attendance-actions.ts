// Decisions D12–14 and D17. This is a transition over trusted facts from one
// authorized transaction. It neither resolves an audience nor sends mail.
import { FixedClock, Temporal, type TimeContext } from '@tactus/clock';
import { z } from 'zod';
import { MAX_ESCALATION_STEPS, PolicyEvaluation } from './attendance-policy.ts';

const id = z.uuid().toLowerCase();
const identity = z.strictObject({
  orgId: id,
  orgPersonId: id,
  ladderId: id,
  stepId: id,
  period: z.strictObject({ kind: z.enum(['production', 'season']), id }),
  action: z.enum(['follow_up', 'draft', 'automatic_email']),
});
const repetition = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('once') }),
  z.strictObject({
    kind: z.literal('recrossing'),
    cooldownSeconds: z.int().nonnegative(),
  }),
  z.strictObject({
    kind: z.literal('recurring'),
    intervalSeconds: z.int().positive(),
  }),
]);
const state = identity.extend({
  sequence: z.int().nonnegative(),
  matched: z.boolean(),
  lastPlannedAt: z.instanceof(Temporal.Instant).nullable(),
  awaitingConfirmation: id.nullable(),
});
const evaluation = identity.extend({
  versionId: id,
  source: z.enum([
    'live',
    'adoption',
    'confirmation',
    'import',
    'replay',
    'simulation',
    'history',
  ]),
  sequence: z.int().positive(),
  matched: z.boolean(),
  explicitlyEnabled: z.boolean(),
  repetition: repetition.default({ kind: 'once' }),
});
export type AttendanceActionState = z.infer<typeof state>;
export type AttendanceActionEvaluation = z.input<typeof evaluation>;

function canPlan(source: AttendanceActionEvaluation['source']) {
  return (
    source === 'live' || source === 'adoption' || source === 'confirmation'
  );
}

/**
 * Compare sequence and save the returned state plus any intent atomically.
 * A losing concurrent transaction reloads both the facts and state. A null
 * transition must never create an intent or consume a future crossing.
 */
export function planAttendanceAction(
  ctx: Pick<TimeContext, 'clock' | 'timeTravel'>,
  facts: AttendanceActionEvaluation,
  previous: AttendanceActionState | null,
) {
  if (ctx.timeTravel !== null) return null;
  const parsed = evaluation.safeParse(facts);
  if (!parsed.success) return null;
  const current = parsed.data;
  const {
    source,
    sequence,
    matched: conditionMatched,
    versionId,
    repetition: repeat,
    explicitlyEnabled,
    ...key
  } = current;
  if ((!explicitlyEnabled && source !== 'adoption') || !canPlan(source))
    return null;
  const prior = state.nullable().safeParse(previous);
  if (!prior.success) return null;
  const old = prior.data;
  if (
    old &&
    (old.orgId !== key.orgId ||
      old.orgPersonId !== key.orgPersonId ||
      old.ladderId !== key.ladderId ||
      old.stepId !== key.stepId ||
      old.action !== key.action ||
      old.period.kind !== key.period.kind ||
      old.period.id !== key.period.id ||
      old.sequence >= sequence)
  )
    return null;

  // Persist a disabled adoption as an exit, retaining the last intent.
  // Re-enabling while still over the threshold is newly applicable.
  const matched = conditionMatched && explicitlyEnabled;
  const now = ctx.clock.now();
  const last = old?.lastPlannedAt ?? null;
  if (last && Temporal.Instant.compare(now, last) < 0) return null;
  // Adoption records a baseline. Ordinary reevaluation must not release
  // newly applicable messages. Confirmation rechecks the same version.
  if (
    source === 'confirmation' &&
    (!matched || !old?.matched || old.awaitingConfirmation !== versionId)
  )
    return null;
  const awaitingConfirmation =
    !matched || source === 'confirmation'
      ? null
      : source === 'adoption' &&
          (!old?.matched || old.awaitingConfirmation !== null)
        ? versionId
        : (old?.awaitingConfirmation ?? null);
  const crossing = !old?.matched || source === 'confirmation';
  let due = false;
  if (source !== 'adoption' && matched && !awaitingConfirmation) {
    if (!last) due = crossing;
    else if (repeat.kind !== 'once') {
      const seconds =
        repeat.kind === 'recurring'
          ? repeat.intervalSeconds
          : repeat.cooldownSeconds;
      due =
        (repeat.kind === 'recurring' || crossing) &&
        now.epochNanoseconds - last.epochNanoseconds >=
          BigInt(seconds) * 1_000_000_000n;
    }
  }
  const next: AttendanceActionState = {
    ...key,
    sequence,
    matched,
    awaitingConfirmation,
    lastPlannedAt: due ? now : last,
  };
  return {
    expectedSequence: old?.sequence ?? null,
    next,
    intent: due ? { ...key, sequence, versionId } : null,
  };
}

// The stable step ID comes from the version's configuration. Its position is
// only a lookup within that version, never part of the deduplication key.
const stepAction = evaluation
  .omit({ source: true, sequence: true, matched: true })
  .extend({ position: z.int().positive().max(MAX_ESCALATION_STEPS) });
export type AttendanceStepAction = z.input<typeof stepAction>;

const snapshot = evaluation
  .pick({ orgId: true, versionId: true, source: true, sequence: true })
  .extend({
    policy: PolicyEvaluation.pick({
      asOf: true,
      ladder: true,
      scope: true,
    }).extend({
      people: z.array(
        PolicyEvaluation.shape.people.element.pick({
          orgPersonId: true,
          stepPosition: true,
        }),
      ),
    }),
  });

/**
 * Index an effective policy evaluation once for a single authorized transaction.
 * Supply its tenant, effective version and source from the trusted reader and
 * use the same fixed instant for evaluation and planning. Never reuse across
 * transactions. A missing person is unknown, not evidence of a correction.
 */
export function prepareAttendanceStepActions(
  ctx: Pick<TimeContext, 'clock' | 'timeTravel'>,
  facts: z.input<typeof snapshot>,
) {
  if (ctx.timeTravel !== null) return null;
  const parsed = snapshot.safeParse(facts);
  if (!parsed.success || !canPlan(parsed.data.source)) return null;
  const { orgId, versionId, source, sequence, policy } = parsed.data;
  const { scope, ladder } = policy;
  if (
    !ladder ||
    ladder.scope !== scope.kind ||
    ladder.windowDays !== null ||
    scope.windowDays !== null ||
    scope.kind === 'rolling_window' ||
    ladder.steps.length > MAX_ESCALATION_STEPS ||
    (scope.kind === 'production' ? scope.seasonId : scope.productionId) !== null
  )
    return null;

  const periodId = (scope.productionId ?? scope.seasonId)?.toLowerCase();
  if (!periodId) return null;

  // The evaluator encodes the transaction instant at PostgreSQL precision.
  const now = ctx.clock.now();
  try {
    if (
      !Temporal.Instant.from(policy.asOf).equals(
        now.round({ smallestUnit: 'microsecond', roundingMode: 'floor' }),
      )
    )
      return null;
  } catch {
    return null;
  }

  const reached = new Map<string, number>();
  for (const { orgPersonId, stepPosition } of policy.people) {
    const person = orgPersonId.toLowerCase();
    const position = stepPosition ?? 0;
    if (reached.has(person) || position > ladder.steps.length) return null;
    reached.set(person, position);
  }
  const fixed = { clock: new FixedClock(now), timeTravel: null };
  return (
    configuration: AttendanceStepAction,
    previous: AttendanceActionState | null,
  ) => {
    const binding = stepAction.safeParse(configuration);
    if (!binding.success) return null;
    const { position, ...action } = binding.data;
    const highest = reached.get(action.orgPersonId);
    if (
      highest === undefined ||
      action.orgId !== orgId ||
      action.versionId !== versionId ||
      action.ladderId !== ladder.id.toLowerCase() ||
      action.period.kind !== scope.kind ||
      action.period.id !== periodId ||
      position > ladder.steps.length
    )
      return null;
    return planAttendanceAction(
      fixed,
      {
        ...action,
        source,
        sequence,
        matched: highest >= position,
      },
      previous,
    );
  };
}

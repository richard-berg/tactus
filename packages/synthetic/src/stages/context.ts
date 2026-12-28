import type { Temporal } from '@tactus/clock';
import { seededUuidv7, type Rng } from '../random.ts';
import type { ProfileKey } from '../profiles.ts';
import type { OrgShape } from '../shape.ts';
import type { SyntheticHandles, SyntheticRows } from '../types.ts';

/** One singer's section in one season, decided by `people` and written by `history`. */
export interface Membership {
  seasonId: string;
  orgPersonId: string;
  sectionId: string;
}

export interface GenerationContext {
  readonly profile?: ProfileKey;
  readonly shape: OrgShape;
  readonly anchor: Temporal.Instant;
  readonly orgId: string;
  readonly slug: string | undefined;
  readonly name: string | undefined;
  readonly status: 'evaluation' | 'live';
  readonly rows: SyntheticRows;
  readonly handles: Partial<SyntheticHandles>;
  readonly memberships: Membership[];
}

/** What a stage sees: the shared plan, and its own random stream. */
export interface StageContext extends GenerationContext {
  /** `fork(stage.name)`: no other stage draws from it. */
  readonly rng: Rng;
  /** A plan ID from this stage's `id` sub-stream. */
  newId(): string;
}

export interface GenerationStage {
  readonly name: string;
  /** Stages that must run first. */
  readonly after: readonly string[];
  generate(ctx: StageContext): void;
}

export function stageContext(base: GenerationContext, rng: Rng): StageContext {
  const ids = rng.fork('id');
  return {
    ...base,
    rng,
    newId: () => seededUuidv7(ids, base.anchor.epochMilliseconds),
  };
}

/** Narrows an optional value a generation step relies on. */
export function required<T>(value: T | undefined): T {
  if (value === undefined) {
    throw new Error('the synthetic plan is missing something a stage needs');
  }
  return value;
}

/** One of `choices` (`[value, share]` pairs whose shares sum to 1). */
export function pickShare<T>(
  rng: Rng,
  choices: readonly (readonly [T, number])[],
): T {
  let left = rng.next() / 0x1_0000_0000;
  for (const [value, share] of choices) {
    left -= share;
    if (left < 0) return value;
  }
  // Shares may sum to a little under 1.
  return required(choices.findLast(([, share]) => share > 0))[0];
}

export const localToday = (ctx: GenerationContext): Temporal.PlainDate =>
  ctx.anchor.toZonedDateTimeISO(ctx.shape.timeZone).toPlainDate();

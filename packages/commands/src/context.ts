import type { Clock, Temporal } from '@tactus/clock';
import type { Actor } from '@tactus/db';
import type { EventSource } from '@tactus/domain';

/** A pretend-now instant (ADR-024). #59 moves this into @tactus/clock as part of `TimeContext`. */
export interface TimeTravel {
  readonly instant: Temporal.Instant;
}

export interface CommandContext {
  /** The caller's clock. `runCommand()` reads it exactly once per command. */
  readonly clock: Clock;
  /** Required, so every caller decides. Commands always refuse while it's set (invariant 16). */
  readonly timeTravel: TimeTravel | null;
  /** A lowercase UUID. Jobs and scripts mint one per run. */
  readonly requestId: string;
  readonly actor: Actor;
  /** The tenant for `org` commands; `null` for `platform` commands. */
  readonly orgId: string | null;
  readonly source: EventSource;
}

/** What `authorize` and `handler` see: the context, plus the command's frozen instant. */
export interface HandlerContext extends Omit<
  CommandContext,
  'clock' | 'timeTravel'
> {
  /** A `FixedClock` at `now`, so `clock.now()` and `uuidv7(clock)` agree with `tactus.now`. */
  readonly clock: Clock;
  readonly now: Temporal.Instant;
}

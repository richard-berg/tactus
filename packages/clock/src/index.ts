// The ponyfill entry uses native Temporal when the runtime has it (Node 26) and the polyfill otherwise (Hermes).
import { Temporal } from 'temporal-polyfill';

export { Temporal };

/** The only source of the current time (ADR-024). Inject it; never read the system clock. */
export interface Clock {
  now(): Temporal.Instant;
}

export class SystemClock implements Clock {
  now(): Temporal.Instant {
    return Temporal.Now.instant();
  }
}

export class FixedClock implements Clock {
  readonly #instant: Temporal.Instant;

  constructor(instant: Temporal.Instant) {
    this.#instant = instant;
  }

  now(): Temporal.Instant {
    return this.#instant;
  }
}

export interface TimeTravel {
  readonly instant: Temporal.Instant;
}

export interface TimeContext {
  /** Domain reads, reports and rendering use this clock. */
  readonly clock: Clock;
  /** Authorization, expiry, rate limits, IDs, logs and audit always use real time. */
  readonly wallClock: Clock;
  readonly timeTravel: TimeTravel | null;
}

export function timeContext(
  wallClock: Clock,
  timeTravel: TimeTravel | null,
): TimeContext {
  return {
    clock: timeTravel === null ? wallClock : new FixedClock(timeTravel.instant),
    wallClock,
    timeTravel,
  };
}

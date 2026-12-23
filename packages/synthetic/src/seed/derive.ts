import { FixedClock, Temporal } from '@tactus/clock';
import type { HandlerContext } from '@tactus/commands';

/**
 * `ctx` as of a fact's notional `instant`, for operations that stamp "now". The transaction's
 * `tactus.now`, and so the audit and event times, stay at the anchor. Throws for an instant after it.
 */
export function deriveContext(
  ctx: HandlerContext,
  instant: Temporal.Instant,
): HandlerContext {
  if (Temporal.Instant.compare(instant, ctx.now) > 0) {
    throw new RangeError('a notional instant is after the anchor');
  }
  return { ...ctx, now: instant, clock: new FixedClock(instant) };
}

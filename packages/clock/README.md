# @tactus/clock

The only way Tactus code reads the current time, and the only place `Temporal` comes from ([ADR-024](../../docs/technical-design.md#adr-024-phase-0-import-first-evaluation-accepted-2026-10-11), [ADR-025](../../docs/technical-design.md#adr-025-time-zones-recurring-events-and-calendar-feeds-accepted-2026-10-11)).

```ts
import { type Clock, FixedClock, SystemClock, Temporal } from '@tactus/clock';
```

- `Clock`: `now(): Temporal.Instant`.
- `SystemClock`: the real time. Only this package may read the system clock (`tactus/no-system-clock`).
- `FixedClock(instant)`: always returns `instant`. Use it in tests and for time travel ("pretend now").
- `Temporal`: native where the runtime has it (Node 26), otherwise the [`temporal-polyfill`](https://github.com/fullcalendar/temporal-polyfill) implementation (Hermes on Expo, older browsers). Import `Temporal` from here, never from the polyfill or the global.

## Inject the clock

Pass a `Clock` through the request or job context, and have code take it as a dependency:

```ts
function recordAttendance(ctx: { clock: Clock }, input: AttendanceInput) {
  const recordedAt = ctx.clock.now();
  // ...
}
```

- The composition root (API server, worker, app shell) creates the `SystemClock` and puts it in each request or job context.
- A time-travel session or a replayed job puts a `FixedClock` there instead, so everything downstream sees the pretend instant.
- **Never keep a clock in a module-level singleton** (`export const clock = new SystemClock()`). Code that reaches for one ignores time travel and makes tests depend on the real time.

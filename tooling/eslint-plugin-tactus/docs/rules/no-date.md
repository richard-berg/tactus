# `tactus/no-date`

Disallows the global `Date`, as a value or as a type.

## Why

[ADR-025](../../../../docs/technical-design.md#adr-025-time-zones-recurring-events-and-calendar-feeds-accepted-2026-10-11) requires all date and time math to use Temporal, never `Date`. `Date` has no time zone or calendar-date type, it is mutable, and its parsing is inconsistent. Recurrence in wall-clock time across DST changes depends on getting this right.

## What it flags

Every reference to the global `Date`: `new Date(...)`, `Date.parse`, `Date.UTC`, `x instanceof Date`, `typeof Date`, `globalThis.Date`, and `Date` in type positions such as `let d: Date` or `Array<Date>`.

A local binding named `Date` (an import, a parameter, a class) is not the global and is not flagged.

## What to use instead

| Instead of                  | Use                                                      |
| --------------------------- | -------------------------------------------------------- |
| A moment in time            | `Temporal.Instant`                                       |
| An event's local date/time  | `Temporal.ZonedDateTime` with the event's IANA time zone |
| An all-day date             | `Temporal.PlainDate`                                     |
| A time of day (call time)   | `Temporal.PlainTime`                                     |
| A length of time            | `Temporal.Duration`                                      |
| `new Date()` / `Date.now()` | The injected `Clock` (see `tactus/no-system-clock`)      |

## Exceptions

Some libraries hand you a `Date` (database drivers, for example). Convert at that boundary in a small adapter, and add the adapter's path to `DATE_ADAPTERS` in the root [`eslint.config.js`](../../../../eslint.config.js). The list starts empty, and each addition needs the operator's review. The adapter still may not read the clock: `tactus/no-system-clock` stays on.

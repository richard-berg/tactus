# `tactus/no-system-clock`

Disallows reading the system clock directly.

## Why

[ADR-024](../../../../docs/technical-design.md#adr-024-phase-0-import-first-evaluation-accepted-2026-10-11) makes this a hard rule: no code reads the system clock. Time travel ("pretend now") and deterministic tests both depend on every piece of code asking the injected `Clock` for the current time.

## What it flags

- `Date.now()`, including `Date.now` passed as a value, `globalThis.Date.now()`, and `const { now } = Date`
- `new Date()` with no arguments
- `Date()` called as a function, which returns the current time as a string
- Any use of `Temporal.Now`, whether `Temporal` is the global or imported from a polyfill

It does not flag `performance.now()` or `process.hrtime()`. Those are monotonic timers for measuring durations, such as request latency. They can't tell you what time it is.

## What to use instead

Take a `Clock` as a dependency and call it:

```ts
// Bad
const sentAt = Temporal.Now.instant();

// Good
const sentAt = clock.now();
```

Tests pass a fixed or controllable clock. Time travel passes a clock pinned to the chosen instant.

## Exceptions

Only `packages/clock` may read the system clock. The override is in the root [`eslint.config.js`](../../../../eslint.config.js).

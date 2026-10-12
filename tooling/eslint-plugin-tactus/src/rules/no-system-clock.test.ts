import { runRule } from '../rule-tester.ts';
import rule from './no-system-clock.ts';

const error = (api: string) => ({ messageId: 'systemClock', data: { api } });

runRule('no-system-clock', rule, {
  valid: [
    'const instant = clock.now();',
    "const d = new Date('2026-10-11T19:00:00Z');",
    'const d = new Date(0);',
    'Date.parse(s);',
    'Temporal.Instant.from(s);',
    'Temporal.PlainDate.from(s);',
    'performance.now();',
    'obj.now();',
    'clock.Now;',
    // Shadowed bindings are not the global Date.
    'function f(Date: { now(): number }) { return Date.now(); }',
    'import { Date } from "./local.js"; Date.now();',
  ],
  invalid: [
    { code: 'Date.now();', errors: [error('Date.now')] },
    { code: 'const t = Date.now;', errors: [error('Date.now')] },
    { code: "Date['now']();", errors: [error('Date.now')] },
    { code: 'globalThis.Date.now();', errors: [error('Date.now')] },
    { code: 'window.Date.now();', errors: [error('Date.now')] },
    { code: 'new Date();', errors: [error('new Date()')] },
    { code: 'new Date;', errors: [error('new Date()')] },
    { code: 'new globalThis.Date();', errors: [error('new Date()')] },
    { code: 'Date();', errors: [error('Date()')] },
    { code: 'const { now } = Date;', errors: [error('Date.now')] },
    { code: 'Temporal.Now.instant();', errors: [error('Temporal.Now')] },
    {
      code: 'Temporal.Now.plainDateISO("America/New_York");',
      errors: [error('Temporal.Now')],
    },
    { code: 'const n = Temporal.Now;', errors: [error('Temporal.Now')] },
    {
      code: 'globalThis.Temporal.Now.instant();',
      errors: [error('Temporal.Now')],
    },
    { code: 'const { Now } = Temporal;', errors: [error('Temporal.Now')] },
    {
      code: 'import { Temporal } from "@js-temporal/polyfill"; Temporal.Now.instant();',
      errors: [error('Temporal.Now')],
    },
  ],
});

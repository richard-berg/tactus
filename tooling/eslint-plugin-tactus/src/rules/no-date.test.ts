import { runRule } from '../rule-tester.ts';
import rule from './no-date.ts';

const error = { messageId: 'date' };

runRule('no-date', rule, {
  valid: [
    'const t = Temporal.Instant.from(s);',
    'const d: Temporal.PlainDate = x;',
    'obj.Date;',
    'const o = { Date: 1 };',
    'type T = { Date: string };',
    // Shadowed bindings are not the global Date.
    'class Date {} new Date();',
    'import { Date } from "./local.js"; const d: Date = new Date();',
    'function f(Date: unknown) { return Date; }',
  ],
  invalid: [
    { code: 'new Date(0);', errors: [error] },
    { code: "new Date('2026-10-11');", errors: [error] },
    { code: 'new Date();', errors: [error] },
    { code: 'Date.parse(s);', errors: [error] },
    { code: 'Date.UTC(2026, 9, 11);', errors: [error] },
    { code: 'x instanceof Date;', errors: [error] },
    { code: 'let d: Date;', errors: [error] },
    { code: 'function f(): Date | null { return null; }', errors: [error] },
    { code: 'type T = Array<Date>;', errors: [error] },
    { code: 'type C = typeof Date;', errors: [error] },
    { code: 'new globalThis.Date(0);', errors: [error] },
    { code: 'const D = Date;', errors: [error] },
  ],
});

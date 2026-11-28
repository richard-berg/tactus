// Target: tooling/eslint-plugin-tactus/src/rules/no-dynamic-error-message.test.ts
import { runRule } from '../rule-tester.ts';
import rule from './no-dynamic-error-message.ts';

const dynamic = { messageId: 'dynamic' };
const noConstructor = { messageId: 'noConstructor' };

runRule('no-dynamic-error-message', rule, {
  valid: [
    // Literal messages at the checked constructors.
    "new Error('x');",
    "Error('x');",
    'new TypeError(`x`);',
    "new SyntaxError('x'); new ReferenceError('x'); new EvalError('x'); new URIError('x');",
    "new globalThis.RangeError('x');",
    "new AppError('import row rejected', { details: { orgPersonId } });",
    // A const bound to an allowed value, at module level or locally, through `as const`.
    "const MSG = 'x'; new RangeError(MSG);",
    "function f() { const MSG = 'x'; throw new RangeError(MSG); }",
    "const A = 'x'; const B = A; new Error(B);",
    "const MSG = 'x' as const; new Error(MSG);",
    // A conditional of two allowed values.
    "new AppError(cond ? 'a' : 'b');",
    "const A = 'a'; new Error(cond ? A : `b`);",
    // No message, or options after it.
    'new Error();',
    "new Error('x', { cause });",
    // AggregateError's and SuppressedError's messages are later arguments.
    "new AggregateError(errs, 'x');",
    'new AggregateError(errs);',
    "new SuppressedError(error, suppressed, 'x');",
    // An options object: its `message` is checked.
    "new AssertionError({ message: 'x', actual, expected });",
    "new assert.AssertionError({ message: 'x' });",
    'new AssertionError({ actual, expected });',
    // Other error classes are not checked at their call sites: their constructors are.
    'new CommandConflictError(pg.constraint);',
    'new AudienceError(issue.code, issue.path);',
    'new ImportRowError(`row ${id}`);',
    // A subclass with a constructor that passes a literal to super().
    "class FooError extends Error { constructor(readonly id: string) { super('foo failed'); } }",
    "class FooError extends RangeError { constructor() { super(cond ? 'a' : 'b'); } }",
    "const MSG = 'x'; class FooError extends Error { constructor() { super(MSG); } }",
    "class FooError extends AggregateError { constructor(errs: Error[]) { super(errs, 'x'); } }",
    "class FooError extends ns.BaseError { constructor() { super('x'); } }",
    // AppError and its direct subclasses: message types are checked by Message<M>.
    'class AppError<M extends string = never> extends Error { constructor(message: Message<M>, options: O = {}) { super(message, options); } }',
    "class ImportRowError extends AppError<'a' | 'b'> {}",
    "class ImportRowError extends AppError<'a'> { constructor(m: 'a') { super(m); } }",
    // An abstract base can't be constructed; its subclasses are checked.
    'abstract class CommandError extends Error { abstract readonly code: string; }',
    // Classes that don't extend an error-like name.
    'class Thing extends Base {}',
    'class Thing { constructor(m: string) { this.m = m; } }',
    // Throws of literals and errors.
    "throw new Error('x');",
    "throw 'bad';",
    'throw `bad`;',
    'throw error;',
  ],
  invalid: [
    // Interpolation and concatenation.
    { code: 'new Error(`a ${b}`);', errors: [{ ...dynamic, column: 11 }] },
    { code: "new Error('a ' + b);", errors: [{ ...dynamic, column: 11 }] },
    { code: 'Error(`a ${b}`);', errors: [dynamic] },
    { code: 'new globalThis.TypeError(`a ${b}`);', errors: [dynamic] },
    // Calls and member expressions.
    { code: 'new Error(String(b));', errors: [dynamic] },
    { code: 'new Error(b.message);', errors: [dynamic] },
    { code: "new Error(parts.join(' '));", errors: [dynamic] },
    // Parameters, imports, let and var.
    {
      code: 'function f(param: string) { return new Error(param); }',
      errors: [{ ...dynamic, column: 46 }],
    },
    {
      code: "import { imported } from './m.ts'; new Error(imported);",
      errors: [dynamic],
    },
    { code: "let m = 'x'; new Error(m);", errors: [dynamic] },
    { code: "var m = 'x'; new Error(m);", errors: [dynamic] },
    { code: 'const m = `a ${b}`; new Error(m);', errors: [dynamic] },
    { code: 'const { m } = o; new Error(m);', errors: [dynamic] },
    { code: 'new Error(undeclared);', errors: [dynamic] },
    // A conditional with a dynamic branch.
    { code: "new AppError(cond ? 'a' : `b ${c}`);", errors: [dynamic] },
    // Spreads.
    { code: 'new Error(...args);', errors: [dynamic] },
    { code: 'new AggregateError(...args);', errors: [dynamic] },
    { code: 'new AssertionError({ ...opts });', errors: [dynamic] },
    // Later message positions and options objects.
    { code: 'new AggregateError(errs, `x ${y}`);', errors: [dynamic] },
    {
      code: 'new SuppressedError(error, suppressed, `x ${y}`);',
      errors: [dynamic],
    },
    {
      code: 'new AssertionError({ message: `x ${y}` });',
      errors: [{ ...dynamic, column: 31 }],
    },
    { code: 'new AppError(`row ${id}`);', errors: [dynamic] },
    // super() in an Error subclass: a template, a parameter, a reassigned parameter.
    {
      code: 'class DecodeError extends RangeError { constructor(fn: string, x: string) { super(`${fn}(): expected ${x}`); } }',
      errors: [dynamic],
    },
    {
      code: 'class FooError extends Error { constructor(m: string) { super(m); } }',
      errors: [dynamic],
    },
    {
      code: 'class FooError extends AppError<string> { constructor(m: string) { m = m.trim(); super(m); } }',
      errors: [dynamic],
    },
    {
      code: "class FooError extends ns.BaseError { constructor(m: string) { super('x: ' + m); } }",
      errors: [dynamic],
    },
    {
      code: 'class FooError extends AggregateError { constructor(errs: Error[], m: string) { super(errs, m); } }',
      errors: [dynamic],
    },
    {
      code: 'class FooError extends Error { constructor(o: { m: string }) { super(o.m); } }',
      errors: [dynamic],
    },
    // A parameter of an inner function is not a constructor parameter.
    {
      code: 'class AppError extends Error { constructor() { const f = (m: string) => { super(m); }; f(""); } }',
      errors: [dynamic],
    },
    // An Error subclass without a constructor inherits the pass-through.
    { code: 'class Oops extends Error {}', errors: [noConstructor] },
    { code: 'class FooError extends TypeError {}', errors: [noConstructor] },
    { code: 'const E = class extends Error {};', errors: [noConstructor] },
    {
      code: 'class SubError extends ImportRowError {}',
      errors: [noConstructor],
    },
    // Thrown strings.
    { code: 'throw `bad ${x}`;', errors: [dynamic] },
    { code: "throw 'bad ' + x;", errors: [dynamic] },
    { code: "throw x + ' bad';", errors: [dynamic] },
  ],
});

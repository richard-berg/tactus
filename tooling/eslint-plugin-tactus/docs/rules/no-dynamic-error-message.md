# `tactus/no-dynamic-error-message`

Requires literal `Error` messages, so values go in properties, where redaction can see them.

## Why

[ADR-017](../../../../docs/technical-design.md#adr-017-data-classification-and-gdpr-baseline-revised-2026-10-10) says `sensitive` values never appear in logs, Sentry, emails, or push ([invariant 10](../../../../docs/domain-model.md#invariants-each-one-gets-a-test)). The logger redacts by key ([ADR-018](../../../../docs/technical-design.md#adr-018-observability)), and an error's `message` and `stack` are free text that it can't inspect. A value built into a message, as in ``new Error(`no member ${email}`)``, gets past it. This rule closes that path (#104).

## What it flags

- **Call sites of the built-in errors and `AppError`:** `Error`, `TypeError`, `RangeError`, `SyntaxError`, `ReferenceError`, `EvalError`, `URIError`, `AggregateError` (its second argument), `SuppressedError` (its third), `AssertionError` (its options' `message`), and `AppError`, called with or without `new`, by name or as a member (`globalThis.Error`, `assert.AssertionError`). The message must be one of:
  - a string literal, or a template literal with no expressions;
  - a `const` in the same module bound to one of these;
  - a conditional whose two branches are both allowed;
  - absent.

  Everything else is reported: interpolation, `+`, calls such as `String(x)` or `.join()`, member expressions, parameters, imports, `let` and `var`, destructured bindings, and spreads.
- **`super(…)` in a class that extends a name ending in `Error`:** the message must be allowed as above. Passing a constructor parameter straight through, as in `super(message)`, is allowed only in `AppError` itself and in classes that extend `AppError` directly, where the `Message<M>` type already rejects values at every call site.
- **A class that extends a name ending in `Error` and declares no constructor,** unless it extends `AppError` or is `abstract`. It would inherit the base's pass-through constructor, so its call sites could take any string.
- **`throw` of a template literal with expressions,** or of a `+` expression with a string operand.

Other error classes' call sites aren't checked: `new CommandConflictError(pg.constraint)` passes a value that the class stores as a property, and its constructor's `super()` call is what's checked.

## What to use instead

In packages that depend on `@tactus/observability`, throw an `AppError` subclass and put the values in `details`, under the key of the field they came from:

```ts
class ImportRowError extends AppError<'import row rejected'> {}
throw new ImportRowError('import row rejected', { details: { orgPersonId } });
```

Elsewhere, attach the values to a plain error:

```ts
throw Object.assign(new Error('the referenced table is not a tenant table'), { table });
```

Redaction matches keys against `sensitive` column names, so use the field's own name (`privateNote`, `orgPersonId`), never a generic key such as `value` or `input`.

## Exceptions

The rule is off, in the root [`eslint.config.js`](../../../../eslint.config.js), for `scripts/**` and `tooling/**` (dev-time code that never handles member data), `**/*.test.ts`, `packages/test-db/**`, `**/src/testing.ts`, and `**/src/fixtures/**` (tests and test-only entry points). No runtime file is exempt.

## Known limits

This rule is defense in depth, like the other hard rules.

- It's syntactic. It doesn't follow aliases (`const E = Error; new E(x)`) or `err.message = x` assignments.
- It doesn't see errors created by third-party code.
- It can't tell whether a value is sensitive, so it bans all interpolation.
- It trusts the name `AppError`: a different class with that name gets the same pass-through.

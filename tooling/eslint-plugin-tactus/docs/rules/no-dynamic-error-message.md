# `tactus/no-dynamic-error-message`

Requires literal `Error` messages, so values go in properties, where redaction can see them.

## Why

[ADR-017](../../../../docs/technical-design.md#adr-017-data-classification-and-gdpr-baseline-revised-2026-10-10) says `sensitive` values never appear in logs, Sentry, emails, or push ([invariant 10](../../../../docs/domain-model.md#invariants-each-one-gets-a-test)). The logger redacts by key ([ADR-018](../../../../docs/technical-design.md#adr-018-observability)), and an error's `message` and `stack` are free text that it can't inspect. A value built into a message, as in ``new Error(`no member ${email}`)``, gets past it. A string `cause` also reaches the logger as free text. The rule checks these paths before logging (#104, #165).

## What it flags

- **Call sites of the built-in errors and `AppError`:** `Error`, `TypeError`, `RangeError`, `SyntaxError`, `ReferenceError`, `EvalError`, `URIError`, `AggregateError` (its second argument), `SuppressedError` (its third), `AssertionError` (its options' `message`), and `AppError`, called with or without `new`, by name or as a member (`globalThis.Error`, `assert.AssertionError`). The message must be one of:
  - a string literal, or a template literal with no expressions;
  - a `const` in the same module bound to one of these;
  - a conditional whose two branches are both allowed;
  - absent.

  Everything else is reported: interpolation, `+`, calls such as `String(x)` or `.join()`, member expressions, parameters, imports, `let` and `var`, destructured bindings, and spreads.
- **Writes to `message` or `stack`** must pass the same literal check. This covers `receiver.message = value`, `receiver.stack = value` and every object-literal source after the target in `Object.assign(target, ...sources)`. The rule looks through type assertions, `satisfies` and non-null assertions on assignment targets. It applies even to indirect targets and receivers of other types. Unrelated metadata is allowed.
- **Constructor causes** in the options after the message must be Errors (including subclasses) or absent. Explicit `undefined` is allowed. This includes `super(…)` targeting these constructors. `AssertionError` and `SuppressedError` have no such options argument. Both lint passes use the TypeScript project's control-flow type at the expression, including the declared `cause` property of an options variable. Every union member must qualify. The rule checks the branches of a conditional cause separately because TypeScript can infer `Error` for the whole expression even when one branch is a plain object. The checker looks for the standard library's `Error` in the type's ancestry, including the base classes of generic types such as `AppError<'inner'>`. This rejects `unknown`, `any`, a variable named `cause` holding a string and a plain object with `name` and `message`.
- **Generic keys in `AppError` options** are reported for `details.value`, `details.input`, `details.message`, `details.text` and `details.data`. This includes shorthand properties, statically resolved computed keys and known properties of typed options or details. The same keys in ordinary application objects are unaffected.
- **`super(…)` in a class that extends a name ending in `Error`** follows the same message rules. Both direct calls and `super(…)` reject a spread at or before the message position, even for a tuple, because it can hide the message or options. Passing a constructor parameter straight through, as in `super(message)`, is allowed only in `AppError` itself and in classes that extend `AppError` directly, where the `Message<M>` type already rejects values at every call site.
- **A class that extends a name ending in `Error` and declares no constructor,** unless it extends `AppError` or is `abstract`. It would inherit the base's pass-through constructor, so its call sites could take any string.
- **`throw` of a template literal with expressions,** or of a `+` expression with a string operand.

The cause and details checks also apply when TypeScript resolves a `new` or `super()` call to the constructor declared by `AppError`. For example, `ImportRowError` below inherits that constructor. A class that declares its own constructor can accept unrelated arguments, as in `new CommandConflictError(pg.constraint)`. The rule checks that constructor's `super()` call.

## What to use instead

In packages that depend on `@tactus/observability`, throw an `AppError` subclass and put the values in `details`, under the key of the field they came from:

```ts
class ImportRowError extends AppError<'import row rejected'> {}
throw new ImportRowError('import row rejected', { details: { orgPersonId } });
```

Narrow a caught value before forwarding it. Omit the cause when the check fails. Never stringify it or use a type assertion to pass it through.

```ts
try {
  await save();
} catch (cause) {
  throw new AppError('save failed', cause instanceof Error ? { cause } : undefined);
}
```

Elsewhere, attach the values to a plain error under their own keys. Keep the message and stack fixed.

```ts
throw Object.assign(new Error('the referenced table is not a tenant table'), { table });
```

Redaction matches keys against `sensitive` column names, so use the field's own name (`privateNote`, `orgPersonId`), never a generic key such as `value` or `input`.

## Exceptions

The rule is off, in the root [`eslint.config.js`](../../../../eslint.config.js), for `scripts/**` and `tooling/**` (dev-time code that never handles member data), `**/*.test.ts`, `packages/test-db/**`, `**/src/testing.ts`, and `**/src/fixtures/**` (tests and test-only entry points). No runtime file is exempt. The one permitted dynamic write is the guarded `out.message = safe(out.message, policy)` in `scrub()` in [sentry-scrub.ts](../../../../packages/observability/src/sentry-scrub.ts). It replaces a Sentry event message with its scrubbed value.

## Known limits

This rule is defense in depth, like the other hard rules.

- Message and assignment checks match constructors and receivers by syntax. Aliases such as `const E = Error; new E(x)`, indirect construction (`Reflect.construct`, `Error.call`, mixins), nonliteral `Object.assign` sources, spreads within those sources, compound assignments and reflective writes are outside this check.
- Computed keys are checked when their expression resolves to a constant or TypeScript infers a single string literal. Unresolved aliases, broader key types and properties hidden by broad types can escape detection. The five generic keys cover common mistakes at the top level of `details`. The rule cannot prove that each value is labeled correctly.
- TypeScript cannot prove runtime identity. For example, `const cause: Error = { name: 'Error', message: email }` erases the distinction between a plain object and an Error at later uses of `cause`. Even without an annotation, TypeScript can infer `Error` for `const cause = flag ? new Error('inner') : { name: 'Error', message: email }`. The rule sees only that inferred type when the variable is passed later. An upstream assertion or mutation can also conceal a non-Error. `AppError`, `ObjectStoreError` and `SecretStoreError` check `instanceof Error` at runtime and drop other causes except explicit `undefined`. Built-in constructors accept arbitrary causes. A genuine Error from outside this codebase can itself contain unsafe text.
- Arbitrary thrown objects, `throw String(x)` and rejected promises are outside the thrown-string check.
- It doesn't see errors created by third-party code.
- It can't tell whether a value is sensitive, so it bans all interpolation.
- It trusts the name `AppError`: a different class with that name gets the same pass-through.

## Repository trial (#165)

The trial ran all four checks across 681 files with inline directives disabled, before changing any application code at `833d6df53edc2165fe26b91d2cbe322ec2903661`. There were two violations and no false positives.

| Location at the trial revision | Finding | Resolution |
| --- | --- | --- |
| `packages/observability/src/app-error.ts:20:50` | `super` received `options.cause` typed as `unknown`. | Narrow `AppErrorOptions.cause` to `Error \| undefined`. |
| `packages/object-store/src/store.ts:36:7` | `super` received `ErrorOptions`, which accepts arbitrary causes. | Forward only Error instances and explicit `undefined`. |

No `Object.assign` source, direct assignment or generic details key failed. The approved Sentry write at `packages/observability/src/sentry-scrub.ts:481` was allowed. No further exception was needed.

After adding inherited constructor and typed computed key checks, the repeat trial found no violations across those 681 files. Replaying the two original source files reproduced both findings at the locations above.

After merging main at `d0456e3`, the integration trial found one further violation in `packages/secrets/src/store.ts:25:44` (#341). `SecretStoreError` forwarded arbitrary causes from `ErrorOptions`. It now forwards only Error instances and explicit `undefined`.

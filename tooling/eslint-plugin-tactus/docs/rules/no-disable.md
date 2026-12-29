# `tactus/no-disable`

Disallows inline comments that turn off `tactus/*` rules.

## Why

The `tactus/*` rules enforce the hard rules in [AGENTS.md](../../../../AGENTS.md). An inline `eslint-disable` would let code break one silently, with the exception buried in a diff instead of in reviewed config.

## What it flags

- `eslint-disable`, `eslint-disable-line`, and `eslint-disable-next-line` comments that name a `tactus/*` rule
- The same comments with no rule list, since they turn off every rule, including `tactus/*`
- `/* eslint tactus/...: off */` inline config

Directives for other rules are fine, for example `// eslint-disable-next-line @typescript-eslint/no-explicit-any -- library type`. The exception is core `no-console`, which is also a hard rule (runtime output goes through the redacting logger in `@tactus/observability`). This rule doesn't flag a `no-console` directive, but the second pass ignores it, so lint still fails.

## The second lint pass

ESLint applies a disable comment to its own location. A blanket `fetch(url); // eslint-disable-line` therefore hides this rule's report as well as the `fetch`. So `pnpm lint` ends with a second pass:

```sh
eslint --no-inline-config --config eslint.hard-rules.config.js .
```

It runs the hard rules and ignores every inline directive. The [error cause check](no-dynamic-error-message.md) uses TypeScript type information here too. In that pass, no comment can turn off a hard rule, and this rule reports every comment that tried.

## What to do instead

Fix the code. If the code is a legitimate exception, such as an adapter that has to convert a library's `Date`, add its path to the overrides in the root [`eslint.config.js`](../../../../eslint.config.js). Justify its scope and preserve the underlying invariant under independent review.

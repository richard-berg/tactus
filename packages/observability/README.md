# @tactus/observability

The structured logger for the API and the worker, and the redaction layer that keeps `sensitive` values out of every sink ([ADR-017](../../docs/technical-design.md#adr-017-data-classification-and-gdpr-baseline-revised-2026-10-10), [ADR-018](../../docs/technical-design.md#adr-018-observability), [invariant 10](../../docs/domain-model.md#invariants-each-one-gets-a-test)).

## Usage

Build the policy once from the schema, and inject the `Clock`:

```ts
import { SystemClock } from '@tactus/clock';
import { schema, sensitiveColumns } from '@tactus/db';
import { createLogger, redactionPolicy } from '@tactus/observability';

const log = createLogger({
  clock: new SystemClock(),
  policy: redactionPolicy(sensitiveColumns(schema)),
  level: 'info', // the default; records below it are dropped
});

log.info('worker started');
log.error({ err, row }, 'import row failed');
const requestLog = log.child({ requestId });
```

Each record is one JSON line on stdout: `{ level, time, msg, ...bindings, ...fields }`. `level` is the label (`"error"`), and `time` is an ISO 8601 instant from the clock. There's no `pid` or `hostname`.

Fields, `child()` bindings, and `err` all pass through `redact()` first. It returns a JSON-safe copy. It never mutates its input and never throws, so logging can't corrupt the caller's row or hide the original error.

- **By key, at any depth:** a property is replaced with `'[redacted]'` when its key matches a `sensitive` column's TypeScript property or SQL name, ignoring case, `_`, and `-`. So `privateNote`, `private_note`, and `PRIVATE-NOTE` all match. This applies in objects, arrays, Map entries, bindings, and `Error` properties.
- **Credentials** (ADR-021): `authorization`, `proxy-authorization`, `cookie`, `set-cookie`, `password`, `secret`, `token`, `api_key`, `access_token`, `refresh_token`, `id_token`, `client_secret`, and `private_key`.
- **`custom`** is redacted wholesale, whatever its contents (#116). Each custom value's class is in its org's `CustomFieldDef`, and the logger has no per-org definitions and must never need a database read. The `custom` columns are also classed `sensitive` (`customColumn()`), so they're redacted by key too.
- Everything else, including `personal` and `directory` values, passes through. A non-sensitive key that normalizes to one of the keys above is redacted too, on purpose.
- **Errors** become `{ type, message, stack, cause?, errors? }` plus their own enumerable properties, following `cause` chains and `AggregateError.errors`.
- **An `AppError`** (#104) becomes `{ type, message, stack, cause?, details }`. `type` is its class name, and `details` is redacted by key like any other property.
- **Database errors** are scrubbed by shape, because their text echoes row values:
  - A Drizzle query error (a string `query` and an array `params`) loses `params`, and its `message` and `stack` become `Failed query: <query>`, keeping the stack frames.
  - Any other string with `Failed query: …\nparams:` loses everything from `\nparams:` on, except the stack-frame lines that end the string. Params are joined raw, so only lines shaped like real V8 frames are kept.
  - A pg error (a five-character SQLSTATE `code` and a `severity`) keeps only `message`, `code`, `severity`, `constraint`, `table`, `column`, `schema`, `dataType`, and `routine`. `detail` (`Failing row contains (…)`), `where`, `hint`, and the rest are dropped.
  - A pg data exception (SQLSTATE class `22`) also quotes the rejected input in its `message`, as in `invalid input syntax for type uuid: "<value>"`. The message is cut at the first `: `, any remaining quoted text becomes `"[redacted]"`, and the `stack` is rewritten to match, or dropped if it can't be.
- **Hostile input:** circular references become `'[circular]'`, nesting deeper than 10 levels `'[truncated]'`, Buffers and typed arrays `'[binary <n> bytes]'`, BigInts strings, and throwing getters, `toJSON`s, and Proxies `'[unserializable]'`. Functions and symbols are omitted.

## Cloud Logging format

`createLogger({ …, format: 'cloud-logging', gcpProjectId, traceContext })` adds the fields [Cloud Logging reads](../../docs/technical-design.md#adr-014-hosting-gcp-cloud-run--cloud-sql). The default, `'tactus'`, is unchanged.

- `severity`: `trace` and `debug` are `DEBUG`, `info` is `INFO`, `warn` is `WARNING`, `error` is `ERROR`, and `fatal` is `CRITICAL`.
- `message`: a copy of `msg`.
- `logging.googleapis.com/trace` (`projects/<gcpProjectId>/traces/<traceId>`), `…/spanId`, and `…/trace_sampled`, from `traceContext()`. They're added after redaction, and left out when it returns `undefined`, throws, or gives an ID that isn't valid hex.
- `gcpProjectId` is required with `traceContext`. The package's logger doesn't depend on OpenTelemetry: the caller injects `traceContext`.

## Sentry

Two subpaths, so that the logger doesn't load the SDK:

- **`@tactus/observability/sentry`:** `sentryOptions()` for `Sentry.init()`, `createSentryReporter()`, `noopErrorReporter`, and the `ErrorReporter` type. The options set `sendDefaultPii: false`, no local variables, no console integration, `extraErrorDataIntegration`, no trace headers on outgoing requests, a `tracesSampler` so that a caller's `sentry-trace` header can't override the sample rate, and the four hooks. The SDK's process handlers are disabled because they print raw errors. Call `installFatalHandlers(log)` once per process, even without a DSN, to safely report unhandled rejections and uncaught exceptions and exit 1.
- **`@tactus/observability/sentry-scrub`** exports `scrubEvent`, `scrubBreadcrumb`, `scrubSpan`, `stripUrl`, `redactionPolicy`, and the `RedactionPolicy` type. It imports only types from `@sentry/core`, so the [browser policy](../../apps/web/README.md#error-reporting) can use it without loading the Node logger or SDK. Use these scrubbers for every Sentry client.

The hooks are the only path to Sentry:

| Field | Treatment |
|---|---|
| `exception.values[*].value` | The `message` of the matching error (by its raw message, through `cause` and `errors`) after `redact()`; with no match, `redact()` of the string |
| Stack frames | `vars` deleted. With an error to compare with, only frames from the stack's own frame lines are kept: Sentry's parser reads `at …` anywhere in a message as a frame |
| `message`, `extra`, `contexts`, `tags`, `user` | `redact()`. Any object with a `query` string loses its `params`, and the context `extraErrorDataIntegration` builds is rebuilt from the redacted error |
| `breadcrumbs` | `console` ones dropped; `message` and `data` redacted |
| `request` | `headers` redacted, by key and by names that suggest a credential (`x-api-key`, `x-csrf-token`); `data`, `cookies`, and `query_string` deleted |
| URLs: `request.url`, `Referer`, `Location`, `transaction` (also in the envelope header), span descriptions, and `url`, `http.url`, `url.full`, `http.target` in data | Query, fragment, and userinfo removed |
| Data keys for queries, fragments, bodies, and cookies | Deleted |

Scrubbing never drops an event and never throws. If it fails, the event sent is `event_id`, `level`, the exception's type with the value `'[redacted]'`, and `tags.scrub_failed`.

Redaction is by key here too, so a value in an error message is removed only where the message's shape gives it away (database errors). Keep messages literal, as below.

## Rules for callers

- **Messages are string literals.** `log.info('saved')` and `log.info({ count }, 'saved')` compile; `` log.info(`saved ${count}`) ``, `'saved ' + id`, and `log.info(someString)` don't. Redaction works on keys, so a value in the message would get past it. Put values in fields. There are no printf-style arguments.
- **Don't interpolate field values into `Error` messages.** ``new Error(`no member ${email}`)`` puts the value in a string, where key-based redaction can't see it. Throw an `AppError` with a literal message and put the values in `details`: `new AppError('no member', { details: { email } })`. A subclass declares its messages: `class ImportRowError extends AppError<'import row rejected' | 'import row duplicated'> {}`. `AppError`'s constructor takes `Message<M>`, so an interpolated template or a `string` doesn't compile. Packages that don't depend on this one attach the values to a plain error instead: `Object.assign(new Error('no member'), { email })`. [`tactus/no-dynamic-error-message`](../../tooling/eslint-plugin-tactus/docs/rules/no-dynamic-error-message.md) enforces this in both lint passes (#163, #165).
- **Keep `message` and `stack` fixed** when writing properties directly or with `Object.assign`. Use the source field name in `AppError` details, such as `{ email }`. The generic keys `value`, `input`, `message`, `text` and `data` hide that name.
- **Forward only Error causes.** For a caught value use `new AppError('save failed', cause instanceof Error ? { cause } : undefined)`. A string cause bypasses key-based redaction. Never cast or stringify an unknown value to forward it.
- **Put each `details` value under the key of the field it came from,** such as `{ privateNote }` or `{ orgPersonId }`, never a generic key like `value` or `input`. Redaction matches keys against `sensitive` column names, so a generic key would let a `sensitive` value through.
- **Don't write to `console`.** `no-console` is a hard rule outside `scripts/` and `tooling/` (ADR-021).

## Adding a sink to the invariant-10 test

Invariant 10 says `sensitive` values never reach logs, Sentry, email, or push. [`src/invariant-10.test.ts`](src/invariant-10.test.ts) enforces it for logs and Sentry (#50, done: the real SDK with a capturing transport), and each new sink adds its scenario there (mail #66 and #68, push #88). The harness is in `@tactus/observability/testing`:

- `canary(label)` returns a unique, recognizable stand-in for a sensitive value, such as `tactus-canary-private-note-1f3a9c2b`.
- `expectNoCanaries(output, canaries)` searches strings, nested objects, Errors (including `stack` and `cause`), Maps, Sets, and Buffers, and fails naming each leaked canary with where it was found and the text around it.
- `captureLogs()` is a logger `destination` that keeps the text and parses the records.

The test makes one canary for every `sensitive` column of the synthetic fixture schema (`@tactus/test-db/fixtures`) and of the production schema (`sensitiveColumns(schema)`), so new tables are covered without editing it; that includes the audit tables' `old_row` and `new_row` (#27). For each canary it runs every entry of `scenarios` (Drizzle and raw `pg` rows, arrays, `Error` properties, `cause` chains, `child()` bindings, `custom`), then inserts the canary into real Postgres so that Drizzle and pg produce real errors.

A second test covers the audit trail (#27). It trips each of the audit trigger's fail-closed checks with a canary in the row being written, and checks the raw Postgres error, before any redaction, as well as the logs. It also reads an audit row holding a canary back through Drizzle and `pg` and logs it whole, inside an array, and as its bare `new_row`. A sink that receives database errors or audit rows sends those through it too.

A third test covers custom fields (#116). It writes a canary into a real `org_person.custom` (seeded by `seedCustomFields()`), reads the row back through Drizzle and `pg`, and logs it whole, inside an array, as `custom` alone, in `child()` bindings, and inside a real Drizzle error whose params echo it. `sensitiveColumns(schema)` includes `org_person.custom`, so the first test plants canaries in it too.

A fifth scenario, `worker` (#156), runs a real graphile-worker with a canary in a payload and in a thrown error's message, through `graphileLogFactory()`.

A fourth test file, [`src/invariant-10-app-error.test.ts`](src/invariant-10-app-error.test.ts), covers `AppError` (#104). For every `sensitive` column it puts a canary in `details`, under the column's property name and under its SQL name, in nested `details` (an object inside an array), and in a `cause`. It also logs an `AppError` whose `cause` is a real Drizzle or pg error that echoes a canary.

The notification email scenario (#68) also lives in the mail suite. It renders every catalog field and checks stored mail, delivery state, captures, recording-provider inputs and logs for canaries from the seeded source columns.

The mail transports' scenario (#66) is [`packages/mail/src/invariant-10.test.ts`](../mail/src/invariant-10.test.ts). It lives there because `@tactus/mail` depends on this package, so a test here would make a workspace cycle. It puts canaries in every part of a message, has the server echo them back in each failure, and decodes the MIME for its positive control. The evaluation capture scenario (#60) also checks the stored outbox row for sensitive canaries and the gate logs for personal values.

To add a sink:

1. Capture what the sink emits: a Sentry transport, a mail outbox, a push payload.
2. Feed it the same inputs: add an entry to `scenarios` if the sink takes a new input shape, and send the database errors through it too.
3. Call `expectNoCanaries()` on everything captured.
4. Extend the positive control so the test proves the sink's raw input really contained each canary. Without it, a test that captures nothing would pass.

## Exports

- `@tactus/observability/sentry` and `@tactus/observability/sentry-scrub`: see [Sentry](#sentry).
- `@tactus/observability`: `AppError`, `createLogger`, `graphileLogFactory` (graphile-worker's log sink, which keeps only the level and scope label), `redact`, `redactionPolicy`, `REDACTED`, and the types `AppErrorOptions`, `Logger`, `LogFn`, `LogLevel`, `Message`, `LoggerOptions`, `RedactionPolicy`, `TraceContext`.
- `@tactus/observability/testing`: `canary`, `expectNoCanaries`, `captureLogs`. For tests only.

The package depends at runtime only on `@tactus/clock`, `pino`, and, for the `sentry` subpath, `@sentry/node`; not on `@tactus/db`, `drizzle-orm`, or `pg`. It recognizes database errors by shape.

The tests need Docker for the database scenarios ([`@tactus/test-db`](../test-db/README.md)).

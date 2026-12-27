# @tactus/api

The HTTP API: Hono and `@hono/zod-openapi` on Node, served at `/api/v1/…` ([ADR-003](../../docs/technical-design.md#adr-003-api-hono--zod-openapi-on-node-lts-api-first), [ADR-028](../../docs/technical-design.md#adr-028-public-api-auth-and-webhooks-accepted-2026-10-11)). Each Zod schema drives runtime validation, the OpenAPI spec, and the generated client in [`@tactus/api-client`](../../packages/api-client/README.md).

```sh
pnpm --filter @tactus/api build
PORT=8080 pnpm --filter @tactus/api start   # node --import ./dist/instrument.js dist/main.js
```

| Route | In the spec? | |
|---|---|---|
| `GET /api/v1/health` | Yes (`getHealth`) | Liveness only; no database check |
| `GET /api/v1/openapi.json` | No | The OpenAPI 3.1 document |
| `GET /api/docs` | No | Swagger UI, sandboxed (see below) |
| Anything else | No | A 404 `not-found` problem, for any method. There's no 405. |

The app serves the full `/api/v1` path itself, so local, self-host, preview, and production URLs match. The spec has no `servers` entry; a client's `baseUrl` is just the origin.

## Composition root and `createApp`

[`src/main.ts`](src/main.ts) is the place that creates the API's real dependencies ([`src/instrument.ts`](#sentry) runs before it) (the [worker](#the-worker) has its own composition root):

- It creates the `SystemClock` and the redacting logger from `@tactus/observability`, in the [Cloud Logging format](../../packages/observability/README.md#cloud-logging-format) with trace fields when `GOOGLE_CLOUD_PROJECT` is set.
- When Sentry was started, it gives the app an `ErrorReporter` that sends to it.
- It reads `PORT`, an integer from 1 to 65535 that defaults to 8080, and exits 1 with a clear message if `PORT` is invalid.
- It serves the app with `@hono/node-server`. On `SIGTERM` or `SIGINT` it stops accepting connections, lets in-flight requests finish, and exits 0.

`createApp({ clock, logger, errorReporter? })` in [`src/app.ts`](src/app.ts) builds the `OpenAPIHono` app. Nothing in `src/` holds a module-level clock, logger, server, or app, and a test enforces it. Tests build as many apps as they like with a `FixedClock`, and call them in process with `app.request()` or `app.fetch()`, never over a socket (`tactus/no-raw-http`). `startServer()` and `parsePort()` in [`src/server.ts`](src/server.ts) are exported for tests.

## The worker

The same image runs the job worker with a different entrypoint ([ADR-005](../../docs/technical-design.md#adr-005-jobs-graphile-worker-postgres-backed)):

```sh
node dist/worker.js          # long-running: queued jobs and cron items
node dist/worker.js --once   # processes the due jobs, then exits
```

| Variable | |
|---|---|
| `DATABASE_URL_WORKER` | A `postgres://` URL logging in as `tactus_worker`, for graphile-worker |
| `DATABASE_URL` | A `postgres://` URL logging in as `tactus_app`, for commands |
| `TACTUS_WORKER_CONCURRENCY` | Jobs run at once, 1 to 32; default 5 |

- It exits 1, with a literal message, on a bad setting, a connection whose role fails `checkRolePosture()`, or a queue schema that isn't up to date. It never migrates, so deploy migrates first.
- On `SIGTERM` or `SIGINT` it lets running jobs finish, starts no other, and exits 0.
- `--once` is for the testbed and Cloud Run jobs. It schedules **no cron items**: graphile-worker does that only in a long-running worker. It also doesn't free a job that a killed worker left locked; a long-running worker does, after 4 hours.
- graphile-worker's log lines reach the output with their level and scope only, never their text.
- [`src/worker.ts`](src/worker.ts) creates the clock and logger; [`src/run-worker.ts`](src/run-worker.ts) does the rest. Only they may import `@tactus/commands/jobs`.

### Clock exceptions

Our code reads time only from the injected clock. These reads happen inside a library:

- **graphile-worker** schedules cron items and retry backoff on its own timer, and compares a job's `run_at` with the database clock.

## `RequestContext`

The first middleware builds one per request, so every response has a request ID, including 404s and 413s. Handlers read it as `c.var.ctx`:

```ts
interface RequestContext {
  readonly clock: Clock; // the injected clock; read time only through it
  readonly requestId: string; // lowercase UUIDv7
  readonly actor: { readonly kind: 'anonymous' };
  readonly log: Logger; // the app's logger, bound to requestId
}
```

It doesn't depend on Hono. #144 widens it with `ctx.org` and `ctx.actor` (X8; #71 supplies signed-in actors), and #59 with time travel.

For #144, build one [`createPermissions` checker](../../packages/commands/src/permissions/checker.ts) in the request's tenant transaction. Supply the result of `actorOrgPersonId`, a wall-clock instant, `defaultResolver` and the redacting logger. Reserve the time-travel clock for domain reads. Keep the checker local to this actor and transaction. #159 supplies the checker only. Routes and `RequestContext` wiring follow separately.

Use the target rules in [domain model §5](../../docs/domain-model.md#5-groups-positions-roles-audiences). A scoped section leader can read event attendance across the choir. Check the affected person before allowing edits or revealing notes or leave reasons. Personal profile fields still require `admin:read` (W6), and sensitive custom fields remain admin-only (C11).

## Request IDs

- Each request gets `uuidv7(clock)` from the app's clock.
- Any inbound `X-Request-Id` is ignored, so a client can't plant a value that later lands in audit rows (`tactus.request_id`).
- Every response has an `X-Request-Id` header, and every problem's `instance` is `urn:uuid:<requestId>`.

## Adding a route

```ts
const getThing = createRoute({
  method: 'get',
  path: '/api/v1/things/{id}', // the full path
  operationId: 'getThing', // unique, camelCase
  tags: ['things'],
  summary: 'Get a thing',
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    200: { description: 'The thing.', content: { 'application/json': { schema: ThingSchema } } },
    ...problemResponses, // documents 4XX and 5XX as application/problem+json
  },
});
app.openapi(getThing, (c) => c.json(thing, 200));
```

- Import `createRoute` and `z` from `@hono/zod-openapi`.
- Spread `problemResponses` into every route's `responses`.
- A JSON request body must set `required: true`.
- Don't pass a per-route validation hook. The app's default hook produces the 415 and 422 problems.
- The spec-conventions test in [`src/openapi.test.ts`](src/openapi.test.ts) fails an operation whose path doesn't start with `/api/v1/`, whose `operationId` is missing, duplicated, or not camelCase, that has no tag or summary, whose request body isn't required, or that doesn't declare 4XX and 5XX `application/problem+json` responses referencing `#/components/schemas/Problem`. The cross-tenant test generator (#22) relies on these conventions.
- Then regenerate the client (below).

## Problems

Every error is an RFC 9457 `application/problem+json` body matching the `Problem` schema:

```ts
{ type, title, status, detail?, instance, errors?: [{ pointer, code, message }] }
```

`problemTypes` in [`src/problems.ts`](src/problems.ts) is the single source of each slug, status, and title:

| Slug | Status | When |
|---|---|---|
| `malformed-request` | 400 | The body can't be parsed as JSON |
| `not-found` | 404 | No matching route, for any method |
| `payload-too-large` | 413 | The body is over 1 MiB (1,048,576 bytes), checked before parsing |
| `unsupported-media-type` | 415 | A JSON operation's `Content-Type` is missing or isn't `application/json` |
| `validation-failed` | 422 | A Zod schema failed on the body, query, path, or headers |
| `internal-error` | 500 | Any unhandled error. The `detail` is generic. |

Rules for adding a problem type:

- Add the slug, status, and fixed English title to `problemTypes`. The `type` URI is `https://jointactus.com/problems/<slug>`.
- Never change an existing slug. Clients localize from `type` and `errors[].code`, never from `title`, `detail`, or `message` (ADR-032), so a slug is part of the public API.
- `detail` and `message` are English and never echo input values.

**400 versus 422:** a body that can't be parsed at all is 400. A body, query, path parameter, or header that parses but fails its schema is 422.

On a 422, `errors[]` has one entry per Zod issue:

- `pointer` is an RFC 6901 JSON Pointer under the location: `/body/a/b`, `/body/items/0`, `/query/limit`, `/path/id`, or `/headers/x-thing`. `~` and `/` in a key are escaped as `~0` and `~1`.
- `code` is the Zod 4 issue code, such as `invalid_type` or `too_small`.
- `message` is built from the schema side of the issue, such as `Expected number` or `Must be at most 20 characters`. It's never Zod's own message, which can quote input such as an unrecognized key or a refinement's text.

The API sends no CORS headers. Unknown routes are 404, never 405.

## Logging

The app logs through the injected `@tactus/observability` logger, which redacts `sensitive` values (ADR-017, ADR-018).

**Access log.** Each request writes one `info` record, except a 2xx `GET /api/v1/health`:

```json
{ "level": "info", "time": "…", "msg": "request", "requestId": "…", "method": "GET", "route": "/api/v1/things/:id", "status": 200, "durationMs": 4 }
```

`route` is the matched route pattern, or `"unmatched"`, never the path or query.

**Errors.** Each 500 also writes exactly one record:

```json
{ "level": "error", "time": "…", "msg": "unhandled error", "requestId": "…", "method": "GET", "route": "/api/v1/things/:id", "status": 500, "errorName": "TypeError" }
```

Here `route` is the pattern, or `null`. The error's message, stack, and cause, and the request's headers and body, are never logged: an error message can carry member data that key-based redaction can't see. A 4xx writes only the access record.

**`ErrorReporter`.** The thrown value also goes to `deps.errorReporter`, once, with `{ requestId, method, route }`; the default does nothing, and a reporter that throws changes nothing. A 4xx isn't reported.

## Sentry

[`src/instrument.ts`](src/instrument.ts) starts the Sentry SDK, and with it OpenTelemetry, before the app's modules load. The image and Compose must run `node --import ./dist/instrument.js dist/main.js`.

| Variable | |
|---|---|
| `SENTRY_DSN` | Sentry or any compatible endpoint, such as GlitchTip. Unset or empty: nothing starts. A malformed one logs a fatal record, without the DSN, and exits 1 |
| `SENTRY_TRACES_SAMPLE_RATE` | 0 to 1; default 0, which traces nothing, whatever a caller's headers ask. Anything else logs a fatal record and exits 1 |
| `TACTUS_ENV` | Sentry's environment; default `local` |
| `TACTUS_RELEASE` | Sentry's release; default `unknown` |
| `GOOGLE_CLOUD_PROJECT` | Turns on the Cloud Logging format |

Every event passes through [the scrubbers](../../packages/observability/README.md#sentry). The SDK's own timestamps are wall-clock, outside the injected clock (ADR-024).

## Docs UI

`GET /api/docs` serves Swagger UI from `swagger-ui-dist`, with the spec inlined in the page:

- `Content-Security-Policy: sandbox allow-scripts; …` gives the page an opaque origin. Even a compromised bundle can't read a member's cookies or make credentialed same-origin calls.
- `connect-src 'none'` and `script-src 'self'` block calling out and third-party code. Nothing loads from another origin.
- The page has no inline script. The spec sits in a `<script type="application/json">` with every `<` escaped, so a description can't close the element, and `init.js` starts Swagger UI with the validator and "Try it out" turned off.
- Assets come from an exact allowlist: `swagger-ui-bundle.js`, `swagger-ui.css`, and `init.js`, each with `nosniff`. Anything else is a 404.

## Regenerating the client

After changing a route or schema, run:

```sh
pnpm --filter @tactus/api generate:openapi
```

It rewrites `packages/api-client/openapi.json` and `packages/api-client/src/generated/schema.ts` from `createApp(…)`, formatted with Prettier. A drift test fails, naming this command, if either committed file is stale. Because `@tactus/api` depends on `@tactus/api-client`, editing those files also changes the Turborepo hash for `@tactus/api#test`.

## Container image

The root [`Dockerfile`](../../Dockerfile) builds one minimal image, `app`, which holds Node, our built code, and its production dependencies ([ADR-002](../../docs/technical-design.md#adr-002-monorepo), [ADR-021](../../docs/technical-design.md#adr-021-security-prevent-app-server-compromise)). It keeps the monorepo layout under `/app`. The entrypoint is Node, and the container's args choose the program:

| Program | Path | Added by |
|---|---|---|
| API (default) | `--import ./apps/api/dist/instrument.js apps/api/dist/main.js` | #24, #50 |
| Worker | `apps/api/dist/worker.js` | #156 |
| Migrator | `apps/api/dist/bin/migrate.js` | #45 |
| DB bootstrap | `apps/api/dist/bin/db-bootstrap.js` | #49 |
| Synthetic seed | `packages/synthetic/dist/bin/seed.js` | #122 (ships in the production image, behind its own guard) |

### Build and run

From the repo root, on a clean checkout:

```sh
docker build -t tactus-app:dev .
docker run --rm --read-only --cap-drop ALL --security-opt no-new-privileges -p 127.0.0.1:8080:8080 tactus-app:dev
docker run --rm -e DATABASE_URL tactus-app:dev packages/db/dist/bin/migrate.js
```

The build needs BuildKit (the default since Docker 23).

### Adding a program or a root

- A program in a package the image already ships needs nothing: build it into that package's `dist/`, and run it by path.
- A new root is a workspace package whose program ships, along with its runtime workspace dependencies. Add it to `ARG IMAGE_ROOTS` at the top of the Dockerfile (space-separated). #122 adds `@tactus/synthetic`.
- Every new workspace package, root or not, needs a `COPY …/package.json` line in both the `build` and `prod` stages. `scripts/dockerfile.test.ts` fails until it has one.
- Only each package's `package.json`, `dist/`, `node_modules/`, and `migrations/` ship. A program that reads another folder at run time needs the `prod` stage to copy it.
- The `prod` stage deletes `src/**/*.ts`, `*.test.*`, `*.tsbuildinfo`, and `.env*` files that third-party packages publish.

### Hardening

The `image` job in [`ci.yml`](../../.github/workflows/ci.yml) proves each property on the built image:

| Smoke test | What it proves |
|---|---|
| Runs locked down | The API serves `/api/v1/health` with a read-only filesystem and no tmpfs, no capabilities, and no new privileges |
| Graceful stop | `docker stop` ends with exit code 0 |
| Non-root by default | The image's user, and the process's UID, are 65532 |
| Can't modify itself on a writable filesystem | The code is root-owned, so writing it, or creating a file in `/app`, fails with `EACCES` even without `--read-only` |
| Read-only means read-only | With `--read-only`, writing fails with `EROFS` |
| No shell | Neither `/bin/sh` nor `/busybox/sh` exists |
| Bad config fails fast | `PORT=0` exits 1 and names `PORT` |
| Other programs run by path | The migrator runs, and every migration ships next to `dist/` |
| Node version | The runtime's major is `.nvmrc`'s |
| Contents, and the SBOM | No tests, sources, `.env` files, or development packages ship |

Cloud Run can't enforce a read-only root filesystem, so there the file ownership protects the code.

### What CI produces

The composite action [`build-image`](../../.github/actions/build-image/action.yml) takes a `revision` (the commit SHA), builds once, and loads the image as `tactus-app:ci`. The calling job sets the digest-pinned `BUILDKIT_IMAGE` and `SYFT_IMAGE`. Its outputs:

- `oci-archive`: the path to `app.oci.tar`.
- `digest`: `sha256:…` of the image manifest in the archive, also written to `digest.txt`.
- `sbom`: the path to `sbom.spdx.json` (SPDX 2.3, from Syft).

A run that passes the gate uploads all three files as the artifact `app-image`, kept 30 days. #45 promotes that archive by digest, and #46 deploys previews from it. The image is dated by its commit, so rebuilding the same commit with a warm cache gives the same digest.

### Vulnerability policy

Grype scans the SBOM and fails on **every** High or Critical finding, whether or not a fix exists. By operator decision (2026-12-24, #24), there's one standing exception: `deb` findings below Critical that Grype calls `wont-fix`. That's Grype's name for Debian's `no-dsa`, `postponed` and `ignored`, so it means there's no fix in this Debian release yet, not that there never will be. Once there is one, the finding fails the gate again. A Critical, and any `npm` or other package type, still fails. The gate is the composite action [`gate-image`](../../.github/actions/gate-image/action.yml): Grype with [`.grype.yaml`](../../.grype.yaml), then [`scripts/grype-policy.ts`](../../scripts/grype-policy.ts) for the Critical limit and the exceptions' dates. PR findings appear under code scanning, category `image`.

[`image-rescan.yml`](../../.github/workflows/image-rescan.yml) runs nightly on `main` and when a release is published. It uploads a full report, with no ignore rules, under code scanning category `image-rescan`, then runs the same gate. A release scans the `app-image` archive that CI built on `main` for that commit, so publish within the 30 days it's kept. The release gets an OpenVEX document (`openvex.json`, from [`scripts/grype-vex.ts`](../../scripts/grype-vex.ts)) that lists the ignored `deb` findings as `under_investigation`, because nobody has assessed them one by one.

Fix a finding by updating the dependency or the base image's digest. If neither can fix it, propose an entry under `ignore` in [`.grype.yaml`](../../.grype.yaml) in a PR, for the operator to approve. Each entry is exactly this shape, for one vulnerability and one package:

```yaml
ignore:
  # reason: <why it's unexploitable here, or why there's no fix>
  # approved-by: operator
  # review-by: YYYY-MM-DD
  - vulnerability: CVE-0000-0000
    package:
      name: libexample\+\+
      type: deb
```

Grype reads `name` as a regular expression that must match the whole name, so escape `.` and `+`. Unescaped, `libstdc++6` matches nothing. The gate fails from the day after `review-by`, until the entry is renewed or removed. An entry like this can also cover a Critical.

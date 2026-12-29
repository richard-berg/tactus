# Tactus on one machine

**Synthetic data only: never load a production dump or import real data here (ADR-015).**

The stack uses the production Dockerfile for the API, worker and
database jobs. The dev override adds Mailpit. Caddy serves a placeholder
until #148 supplies the SPA and its headers. The stack starts empty.

## Prerequisites

Run commands from the repository root with Node 26, Docker Engine for Linux
containers and Compose v2 with `up --wait` support. Reserve IPv4 loopback
port 8080 (or set `TACTUS_HTTP_PORT`) and port 8025 for dev.

## Prepare the environment

```sh
node scripts/compose-env.ts
```

The generator writes fresh random credentials to `deploy/compose/.env` with
mode 0600. It prints only the empty template in `.env.example`. Git and the
Docker build exclude the generated file. Keep the same file across restarts.
The generator refuses to overwrite it unless you pass `--force`, which also
resets custom settings. Only regenerate after discarding the old volumes.
Shell variables override the file, so start in a clean shell.
Never share populated templates, rendered Compose configuration or container
inspection output.

| Input | Local setting |
| --- | --- |
| `TACTUS_PG_ADMIN_PASSWORD`, `TACTUS_MIGRATOR_DB_PASSWORD`, `TACTUS_APP_DB_PASSWORD`, `TACTUS_WORKER_DB_PASSWORD` | Separate URL-safe passwords, for example 32 random bytes each encoded as unpadded base64url. Compose inserts these into URLs without escaping. |
| `TACTUS_AUTH_SECRET` | 48 random bytes encoded as base64url. Only the API receives this value. |
| `TACTUS_GARAGE_RPC_SECRET`, `TACTUS_GARAGE_ADMIN_TOKEN` | Each is 32 random bytes encoded as 64 lowercase hex characters. |
| `TACTUS_S3_ACCESS_KEY_ID`, `TACTUS_S3_SECRET_ACCESS_KEY` | `GK` followed by 24 lowercase hex characters and an independent 64-character lowercase hex secret. Only Garage initialization uses this pair. |
| `TACTUS_BOOTSTRAP_EMAILS` | Optional worker input. Leave empty or supply synthetic addresses only. |
| `TACTUS_AUTH_MAIL_FROM`, `TACTUS_MAIL_FROM_DOMAINS` | Default to `Tactus <login@mail.example.test>` and `mail.example.test`. |
| `TACTUS_NOTIFY_MAIL_DOMAIN` | The API and worker default to `mail.example.test`. |

Compose sets `TACTUS_APP_ORIGIN` for both the API and worker from the local HTTP port.
The API sends template tests and the worker sends notifications from
`notify@<org-slug>.<TACTUS_NOTIFY_MAIL_DOMAIN>`.
`TACTUS_MAIL_FROM_DOMAINS` permits each listed domain and its subdomains.
The default covers `org-a.mail.example.test`. To restrict notifications to
that synthetic org, use a separate base such as `notify.example.test` and
list `mail.example.test,org-a.notify.example.test` to retain the login sender.
The org mail gate still applies.

Compose leaves import processing disabled. The generator reserves a 32-byte
`TACTUS_SECRETS_KEY`. Leave the store, directory, endpoint, region and bucket
settings empty. The internal S3 endpoint is `http://garage:3900` in region
`garage` with path-style bucket access. The separate [local import worker](../../apps/api/README.md#local-imports)
requires loopback services and a private file store. Compose supplies neither
to the worker.

## Dev with Mailpit

Use the same project and files throughout the session.

```sh
tactus_dev() {
  docker compose -p tactus-dev -f deploy/compose/compose.yaml -f deploy/compose/compose.dev.yaml "$@"
}
tactus_dev up --build --wait --wait-timeout 300
tactus_dev ps -a
```

- [Tactus](http://localhost:8080/) and [deep links](http://localhost:8080/some/deep/link)
  serve `tactus-web-placeholder`. Adjust the port if overridden.
- [API docs](http://localhost:8080/api/docs) and
  [health](http://localhost:8080/api/v1/health) share the same origin.
  Caddy replaces `X-Tactus-Client-Ip` with the socket peer address.
- [Mailpit](http://127.0.0.1:8025/) captures dev mail. The API and worker
  use `mailpit:1025` without TLS. The override clears both upstream SMTP
  credentials. SMTP, Postgres, Garage, the API and worker have no host ports.

Postgres must accept TCP connections before bootstrap. Migration runs after
bootstrap succeeds. In parallel, Garage initialization assigns a 10 GiB
single-node layout on first boot, creates `tactus-media` and `tactus-imports`
and grants `tactus-app` read and write access to both. An initialized layout,
key, buckets and grants need no further writes.

Check that `db-bootstrap`, `db-migrate` and `garage-init` exit zero. The API
and worker wait for migration and Garage initialization to succeed. Since #156
the worker starts by default without a profile. It uses `DATABASE_URL_WORKER`
as `tactus_worker` for the queue and `DATABASE_URL` as `tactus_app` for commands.

### Optional seeding

Once #122 ships, replace the quoted placeholder below with its packaged
synthetic seed path from `apps/api/README.md`. Use the running dev stack
and synthetic fixtures only. Omit `--dump` and any admin URL.

```sh
tactus_dev run --rm --no-deps -e TACTUS_AUTH_SECRET= api '<image-relative path to the #122 synthetic seed program>'
```

Compose inherits the API service environment even with `--no-deps`. Keep
`-e TACTUS_AUTH_SECRET=` before `api` to clear the authentication secret for
this one-off process while retaining the `tactus_app` database URL.

### Stop or reset

`tactus_dev down` keeps the database and Garage volumes. Initialization
does not rotate the persisted Postgres admin password or S3 secret.
To **delete the disposable dev database, Garage metadata and all objects**,
run `tactus_dev down -v`. Repeat the start command for an empty stack.

## Self-host core

Use a separate project and the core file alone. Set `TACTUS_SMTP_HOST` to a
reachable test SMTP relay. `TACTUS_SMTP_PORT` defaults to 587,
`TACTUS_SMTP_SECURITY` to `starttls` and `TACTUS_SMTP_ALLOW_INSECURE` to
`false`. For authentication supply both `TACTUS_SMTP_USER` and
`TACTUS_SMTP_PASSWORD`. Keep the sender domain in the configured allowlist.

```sh
docker compose -p tactus-local -f deploy/compose/compose.yaml up --build --wait --wait-timeout 300
docker compose -p tactus-local -f deploy/compose/compose.yaml ps -a
```

Only Caddy publishes a port, on IPv4 loopback. This setup uses plain HTTP, a
single database and one storage node. Public ingress, TLS, backups, replication
and production data handling are outside this setup.

## Verification

Run `pnpm exec vitest run scripts/compose.test.ts scripts/compose-env.test.ts`
for the offline checks. CI's `compose-smoke` job builds the app, checks health,
the request ID, placeholder pages and headers, API docs and Mailpit. It verifies
that the three initialization jobs run successfully twice on the same volumes,
checks logs for generated values and removes the disposable stack.

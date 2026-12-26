# Tactus on one machine

**Synthetic data only: never load a production dump or import real data here (ADR-015).**

This is a local draft of the self-host stack. The dev override adds Mailpit. Caddy
serves a placeholder until the SPA and its headers land in #148. Everything
starts empty. Run commands from the repository root.

## Before starting a stack

Use Node 26, Docker Engine with Linux containers and Docker Compose v2 with
`up --wait` support. Reserve loopback port 8080 (or set `TACTUS_HTTP_PORT`)
and port 8025 for dev. The following work must happen separately.

- Land the URL-driven `bootstrapDatabase()` and `db-bootstrap` program from #49.
  The admin connects to `postgres`. The three role URLs all target `tactus`,
  owned by `tactus_migrator`.
- Check that the root Dockerfile packages the API, worker, bootstrap, migrator,
  migrations and runtime dependencies in one `tactus-app:local` image. Its
  Node entrypoint runs as 65532 in `/app`. Keep the default instrumented API
  command. The other commands are `apps/api/dist/worker.js`,
  `apps/api/dist/bin/db-bootstrap.js` and `packages/db/dist/bin/migrate.js`.
  Revisit the last path when #45 supplies the replacement migrator.
- Confirm `deploy/compose/.env` is covered by `.gitignore` and excluded from
  the image build context before using a local credentials file. Neither ignore
  file is changed here. Keep credentials out of the checkout and build logs.

### Environment template

```sh
node scripts/compose-env.ts
```

This prints empty assignments only. It never reads existing values or writes
files. Supply fresh, independent, machine-local values through the environment
of the Compose process. Never paste filled templates, rendered Compose config
or container inspection output into tickets or CI logs.

| Input | Local setting |
| --- | --- |
| `TACTUS_PG_ADMIN_PASSWORD`, `TACTUS_APP_DB_PASSWORD`, `TACTUS_MIGRATOR_DB_PASSWORD`, `TACTUS_WORKER_DB_PASSWORD` | Separate URL-safe passwords, e.g. 32 random bytes each encoded as unpadded base64url. Compose embeds them in URLs without escaping. |
| `TACTUS_AUTH_SECRET` | 48 random bytes encoded as base64url. |
| `TACTUS_GARAGE_RPC_SECRET`, `TACTUS_GARAGE_ADMIN_TOKEN` | Each is 32 random bytes encoded as 64 lowercase hex characters. |
| `TACTUS_S3_ACCESS_KEY_ID`, `TACTUS_S3_SECRET_ACCESS_KEY` | `GK` followed by 24 lowercase hex characters, and a separate 64-character lowercase hex secret. Only the initializer consumes this pair. |
| `TACTUS_BOOTSTRAP_EMAILS` | Optional worker input. Leave empty or use synthetic addresses only. |
| `TACTUS_AUTH_MAIL_FROM`, `TACTUS_MAIL_FROM_DOMAINS` | Default to `Tactus <login@mail.example.test>` and `mail.example.test`. |

Leave the reserved `TACTUS_SECRET_STORE`, `TACTUS_SECRETS_DIR` and
`TACTUS_SECRETS_KEY` (future 32-byte key) empty until #47. The S3 endpoint,
region and bucket settings await #150. The intended internal endpoint is
`http://garage:3900` in region `garage` with path-style bucket access.

## Dev with Mailpit

After the prerequisites are satisfied, use the same project and files for
every operation in this shell.

```sh
tactus_dev() {
  docker compose -p tactus-dev -f deploy/compose/compose.yaml -f deploy/compose/compose.dev.yaml "$@"
}
tactus_dev up --build --wait --wait-timeout 300
tactus_dev ps -a
```

- Open [Tactus](http://localhost:8080/) or a deep link such as
  [this example](http://localhost:8080/some/deep/link). Both serve
  `tactus-web-placeholder`. Adjust the port if overridden.
- [API docs](http://localhost:8080/api/docs) and
  [health](http://localhost:8080/api/v1/health) share that origin. Caddy
  replaces `X-Tactus-Client-Ip` with the peer address.
- [Mailpit](http://127.0.0.1:8025/) catches dev mail. Both app processes
  use `mailpit:1025` without TLS or inherited SMTP credentials. SMTP,
  Postgres, Garage, the API and the worker have no host ports.

Postgres must accept TCP connections before bootstrap. Migration follows a
successful bootstrap. Independently, Garage initialization assigns a 10 GiB
single-node layout on first use, creates `tactus-media` and `tactus-imports`
and grants `tactus-app` read and write access to both. The API and worker
wait for migration and storage initialization. All three one-shot containers
should exit zero. The worker is enabled by default since #156, with
`DATABASE_URL_WORKER` for the queue and the app `DATABASE_URL` for commands.
No worker profile is needed.

### Optional seeding

Seeding is a separate operation. Once #122 provides a packaged synthetic seed
program, substitute its image-relative path in this command template. It uses
the API service's app-role connection. Leave out `--dump` and any admin URL.

```sh
tactus_dev run --rm --no-deps api '<path to the #122 synthetic seed program>'
```

### Stop or reset

`tactus_dev down` keeps the database and Garage volumes. Keep their original
credentials across restarts. Initialization does not rotate an existing S3
secret or reset a persisted Postgres admin password. For a **destructive**
reset of this disposable dev project only, run `tactus_dev down -v`. This
deletes the database, Garage metadata and objects. Repeat the start command
to rebuild an empty stack.

## Self-host core

Use a separate project with the core file alone. Set `TACTUS_SMTP_HOST` to
a reachable test SMTP relay. `TACTUS_SMTP_PORT` defaults to 587,
`TACTUS_SMTP_SECURITY` to `starttls` and `TACTUS_SMTP_ALLOW_INSECURE` to
`false`. If authentication is required, supply both `TACTUS_SMTP_USER` and
`TACTUS_SMTP_PASSWORD`. Keep the sender domain in the configured allowlist.

```sh
docker compose -p tactus-local -f deploy/compose/compose.yaml up --build --wait --wait-timeout 300
docker compose -p tactus-local -f deploy/compose/compose.yaml ps -a
```

Only Caddy publishes a port, on IPv4 loopback. This setup provides plain
HTTP, a single database and one storage node. Public ingress, TLS, backups,
replication and production data handling are outside this draft.

## Operator verification still required

Validate the pinned images and Garage v2 API against a disposable stack.
Check that `/api/v1/health` returns `{"status":"ok"}` and `X-Request-Id`,
`/api/docs` and Mailpit's `/api/v1/info` return 200, and both placeholder
paths carry the marker, `Content-Security-Policy: default-src 'none'` and
`X-Content-Type-Options: nosniff`. Run `tactus_dev up --wait --wait-timeout 300`
again with the same volumes and verify the three successful exits again.
Check for secret values in logs without printing matches. The operator still
needs to add the separate CI smoke job, unconditional disposable-volume
cleanup and required check (#74).

# @tactus/object-store

The API and worker use one `ObjectStore` per bucket. Cloudflare R2 and Garage
both use the S3 API with path-style addressing. Only an operator can configure
the endpoint (ADR-021, S4). Never use an endpoint supplied by a tenant or import.

## Interface

- `put(key, body, opts?)` takes a `Uint8Array` or an `AsyncIterable<Uint8Array>`.
  It resolves to `{ size }` in bytes. Optional `contentType` and `contentEncoding`
  set the corresponding S3 metadata. The default write limit is 512 MiB.
  Pass `maxObjectBytes` to either factory to change it. A size violation
  aborts the upload before commit and preserves any previous object. A backend
  error can also mean the server committed the write but the reply was lost.
  Check the stored object before retrying an ambiguous write.
- `get(key)` resolves to an async iterable of byte chunks. Consume the stream
  promptly. A missing key rejects with `not_found`.
- `head(key)` returns the size or `null` if the object is missing.
- `list(prefix)` yields `{ key, size }` in lexical order across pages.
- `delete(key)` succeeds even if the key is absent. `deletePrefix(prefix)` removes
  matching keys in batches of up to 1,000 and returns the count. A second call
  returns zero. A batch failure can leave earlier batches deleted.

Catch `ObjectStoreError` and inspect `code` (`invalid_key`, `not_found`,
`too_large` or `backend`). Keep keys, contents and credentials out of logs.
The adapter removes the SDK response and reflected text from error causes.

`@aws-sdk/client-s3` supplies the S3 commands, signing and default retries.
`@aws-sdk/lib-storage` supplies `Upload` for streaming multipart writes and
cleanup. Both are Apache-2.0. Presigning, CORS and bucket provisioning are
outside this package.

## Keys

`validateKey` accepts at most 1,024 bytes matching
`^[a-z0-9][a-z0-9/_.=-]*$`. Leading slashes, doubled slashes and whole
`.` or `..` segments are invalid. `validatePrefix` also requires a trailing
slash within that limit, so `imports/r1/` cannot match `imports/r10/`.
Build the tenant prefix from the authorized org ID. Validation checks the
path syntax and callers enforce tenant ownership.

## Configuration

`objectStoreFromEnv(env, 'imports')` and `objectStoreFromEnv(env, 'media')`
require the four connection settings and the selected bucket. A missing
setting reports its variable name only.

| Environment variable | `createS3ObjectStore` option |
| --- | --- |
| `TACTUS_S3_ENDPOINT` | `endpoint` |
| `TACTUS_S3_REGION` | `region` |
| `TACTUS_S3_ACCESS_KEY_ID` | `accessKeyId` |
| `TACTUS_S3_SECRET_ACCESS_KEY` | `secretAccessKey` |
| `TACTUS_S3_BUCKET_MEDIA` | `bucket` for media |
| `TACTUS_S3_BUCKET_IMPORTS` | `bucket` for imports |

The [local import worker](../../apps/api/README.md#local-imports) requires
Garage on `http://127.0.0.1:<port>` and the dedicated `tactus-imports` bucket.
On this loopback host the adapter pins the SDK defaults to prevent automatic
instance metadata lookups and disables S3 region redirects.

## Testing

Import `createMemoryObjectStore` from `@tactus/object-store/testing` for a
fresh in-memory store. Its additional `keys()` method returns a sorted copy.

Run `pnpm --filter @tactus/object-store test` in the Linux devcontainer
with Docker available. Vitest global setup starts a disposable Testcontainers
Garage using the [Compose image pin](../../deploy/compose/compose.yaml) and
[single-node config](../../deploy/compose/garage.toml). It provisions a layout,
a synthetic key and a bucket through the v2 admin API using
`createTestGuardedClient` restricted to the mapped loopback admin port.
The shared suite runs against this instance and the memory store. A separate
instance is stopped during the log privacy test. No external bucket or
environment credentials are needed.

The factory also accepts the Compose names `TACTUS_S3_MEDIA_BUCKET` and
`TACTUS_S3_IMPORTS_BUCKET` when the corresponding `TACTUS_S3_BUCKET_*` variable is unset.

# Tactus edge

This package contains the Cloudflare Worker and static routing configuration for offline review (#148). It has no deployment command, credentials or live bindings.

## Routes and headers

[`wrangler.jsonc`](wrangler.jsonc) assigns staging to `staging.jointactus.com` and production to `jointactus.com`. The configuration disables Workers development and preview URLs. The assets layer serves `apps/web/dist` with SPA fallback for navigation such as `/o/choir/rehearsals`. The [web build](../web/vite.config.ts) writes `_headers` from [`SPA_HEADERS`](../web/security-headers.ts), including the CSP. The Worker does not render the SPA or add these headers to API responses.

Only `/api/*` runs the Worker first. Direct calls outside that prefix return 404. The Worker reserves `/api/_sentry` for the browser tunnel and sends remaining requests through the [proxy](src/proxy.ts). The proxy takes the path and query from the request and sends the method, body stream, cookies, authorization and CSRF headers to the environment's `API_ORIGIN`. That binding must be a bare HTTPS origin. The proxy discards the incoming Host, connection and framing fields, Cloudflare and forwarding headers, and both Tactus trust headers. It then sets the following fields.

- `x-tactus-edge-auth` carries the environment's `EDGE_SECRET`. The [shared schema](../../packages/domain/src/edge.ts) requires at least 32 visible ASCII bytes and excludes commas.
- `x-tactus-client-ip` comes only from a single valid `CF-Connecting-IP` supplied by Cloudflare. Missing or invalid addresses leave the field absent, so the API uses its unknown bucket when configured to trust this header.

Fetch uses `no-store` and manual redirects. The proxy returns the original response, including separate `Set-Cookie` headers. It never follows a redirect with the credential. Invalid bindings or failed upstream requests return an empty 502 without logging the error.

## Browser error tunnel

The [tunnel](src/sentry-tunnel.ts) receives only `POST /api/_sentry`. It drops requests with 204 when `SENTRY_BROWSER_DSN` is absent, the target is outside the two hosted HTTPS origins, or a supplied Origin differs from the target. That keeps reporting disabled on preview hosts even if a binding is present. This reporting check provides no preview authorization. Other methods return 405 and subpaths return 404. These requests never reach the API. With a valid binding the Worker enforces a 200 KiB input limit while streaming, checks the placeholder DSN in the first JSON line and replaces it with the configured project DSN. The header retains only that DSN and validated event ID and timestamp when supplied. It leaves subsequent bytes opaque and never logs the contents. [The browser](../web/README.md#error-reporting) scrubs the event before sending.

Only the operator's HTTPS binding can select the ingest authority and numeric project. The Worker sends the envelope to `/api/<project>/envelope/` with a fresh content type and no incoming headers, credentials, referrer or redirects. It returns an empty response with upstream status, preserving a numeric `Retry-After` on 429. Invalid bindings and transport errors return 502.

Activation requires separate review and rollout. Verify the browser project, privacy settings, source IP handling, rate limits and synthetic canaries in staging. The placeholder is public and does not authenticate clients. The proposed deployment would supply the optional Worker binding from the operator-populated `sentry-browser-dsn` secret via `tactus-deployer` after access review. This package creates no secret, permissions or workflow. Keep the binding absent and the web build opt-in unset pending approval.

## Offline verification

Run `pnpm --filter @tactus/edge typecheck`, `pnpm --filter @tactus/edge lint` and `pnpm --filter @tactus/edge test`. The runtime uses Web Worker APIs with a separate Node test project. Vitest replaces Fetch with a fake upstream and checks the JSONC routing contract. The web package tests check the generated headers. These tests do not exercise Cloudflare.

## Rollout prerequisites

Deployment requires a separate operator-reviewed change. It needs the Cloudflare toolchain and runtime checks, DNS, environment-specific credentials, access review and a deployment workflow. Keep source maps out of the public asset upload. Build the domain package for its runtime exports and the SPA for its static files. Supply the verified Cloud Run HTTPS origin and a separate random secret for each environment through protected bindings. Never put these secrets in the web build, repository or logs.

For an authorized rollout, verify staging first. Check the SPA, CSP, deep links, proxied health and replacement of the trust headers at the edge before enabling the [API origin lock](../api/src/edge-auth.ts) with the same `TACTUS_EDGE_SECRET`. Confirm that direct requests to `/api/v1/openapi.json` return 403, the edge path succeeds and direct `GET /api/v1/health` still works. Enable `TACTUS_CLIENT_IP_HEADER=x-tactus-client-ip` only after confirming the locked API accepts protected requests exclusively from the trusted Worker. Production requires separate approval and the same checks. Keep the lock and client IP trust unset in Compose and previews.

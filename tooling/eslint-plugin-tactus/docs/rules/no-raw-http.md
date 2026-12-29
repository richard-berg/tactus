# `tactus/no-raw-http`

Disallows outbound network APIs other than the guarded HTTP client.

## Why

[ADR-021](../../../../docs/technical-design.md#adr-021-security-prevent-app-server-compromise) requires all outbound HTTP to tenant-, third-party-, or import-supplied URLs (webhooks, embeds, importers) to go through the guarded client, which blocks private, link-local, and metadata-server addresses. Any other way out of the server is a server-side request forgery (SSRF) risk: a crafted URL could reach the cloud metadata server and steal a service-account token.

This rule is defense in depth. It doesn't replace review.

## What it flags

- The globals `fetch`, `XMLHttpRequest`, `WebSocket`, and `EventSource`, including through `globalThis` or `window`
- Client APIs of Node built-ins, with or without the `node:` prefix:
  - `http` and `https`: `request`, `get`
  - `http2`: `connect`
  - `net`: `connect`, `createConnection`, `Socket`
  - `tls`: `connect`
- Any import of `dgram`, `undici`, `axios`, `got`, `node-fetch`, `ky`, `superagent`, `needle`, `request`, or `phin`
- Any import of a network SDK (`@aws-sdk/*`, `@google-cloud/*`, `@sentry/*`, `@opentelemetry/exporter-*`, `nodemailer`, `aws4fetch`) whose exact specifier isn't in `infrastructureModules`
- Re-exports of any of the above, and a dynamic `import()` or `require()` of `http`, `https`, `http2`, `net`, or `tls` whose use it can't follow. The name may be a quoted string, or a template or concatenation of constants

Other parts of those built-ins are fine, for example `createServer` from `node:http`. Type-only imports are fine too.

## What to use instead

The guarded client in [`packages/http-guard`](../../../../packages/http-guard/README.md), which blocks private, link-local, and metadata-server addresses:

```ts
import { createGuardedClient } from '@tactus/http-guard';

const client = createGuardedClient({
  timeoutMs: 10_000,
  maxResponseBytes: 1024 * 1024,
  maxRedirects: 3,
  userAgent: 'Tactus/1.0',
});
const response = await client.fetch(url);
```

## Exceptions

The overrides are in the root [`eslint.config.js`](../../../../eslint.config.js):

- `packages/http-guard/src/transport.ts`, the guarded client's one module that imports `undici`. The rest of the package is checked.
- [`apps/edge/src/proxy.ts`](../../../../apps/edge/src/proxy.ts) forwards `/api/*` to the operator-configured HTTPS API origin (S4, #148). Only the path and query come from the client. Redirects are returned to the client without a second fetch. The Worker entry point and tests remain checked.
- [`apps/edge/src/sentry-tunnel.ts`](../../../../apps/edge/src/sentry-tunnel.ts) is the only other edge exception (S4, #147). It handles `POST /api/_sentry` and drops envelopes when `SENTRY_BROWSER_DSN` is absent. Only the operator's validated binding selects the HTTPS ingest host and project. The tunnel caps input at 200 KiB, requires the placeholder DSN in the envelope header and never follows redirects.
- `apps/web`, `apps/mobile`, and `packages/api-client`. SSRF is a server-side risk, and browser and native code only call our own API, under the web app's Content Security Policy.

## Infrastructure SDKs

Endpoints the operator configures for infrastructure (SES, S3/R2, SMTP, Secret Manager, Sentry and OTel exporters) don't need the guard: no tenant, third party, or import chooses their URL (decision S4). Their SDKs open their own connections, so each module that's allowed is listed, as an exact specifier with no globs, in the rule's `infrastructureModules` option. The list is `INFRASTRUCTURE_MODULES` in [`eslint.config.js`](../../../../eslint.config.js). Verify each entry against this trust boundary. A task that adds such an SDK appends it in its own PR.

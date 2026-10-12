# `tactus/no-raw-http`

Disallows outbound network APIs other than the guarded HTTP client.

## Why

[ADR-021](../../../../docs/technical-design.md#adr-021-security-prevent-app-server-compromise) routes all outbound HTTP (webhooks, embeds, importers) through one guarded client that blocks private, link-local, and metadata-server addresses. Any other way out of the server is a server-side request forgery (SSRF) risk: a crafted URL could reach the cloud metadata server and steal a service-account token.

This rule is defense in depth. It doesn't replace review.

## What it flags

- The globals `fetch`, `XMLHttpRequest`, `WebSocket`, and `EventSource`, including through `globalThis` or `window`
- Client APIs of Node built-ins, with or without the `node:` prefix:
  - `http` and `https`: `request`, `get`
  - `http2`: `connect`
  - `net`: `connect`, `createConnection`, `Socket`
  - `tls`: `connect`
- Any import of `dgram`, `undici`, `axios`, `got`, `node-fetch`, `ky`, `superagent`, `needle`, `request`, or `phin`
- Re-exports of any of the above, and a dynamic `import()` or `require()` of `http`, `https`, `http2`, `net`, or `tls` whose use it can't follow

Other parts of those built-ins are fine, for example `createServer` from `node:http`. Type-only imports are fine too.

## What to use instead

The guarded client in `packages/http-guard`, which blocks private, link-local, and metadata-server addresses.

## Exceptions

The overrides are in the root [`eslint.config.js`](../../../../eslint.config.js):

- `packages/http-guard`, which implements the guarded client
- `apps/web`, `apps/mobile`, and `packages/api-client`. SSRF is a server-side risk, and browser and native code only call our own API, under the web app's Content Security Policy.

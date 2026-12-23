# @tactus/http-guard

The guarded outbound HTTP client ([ADR-021](../../docs/technical-design.md#adr-021-security-prevent-app-server-compromise), attack vector "server-side request forgery"). However a URL is written, and wherever its redirects or DNS answers point, the client never connects to a loopback, private, link-local, metadata, or otherwise non-public address. It also bounds time and response size.

## Which calls must use it

Every request to a URL that comes from a **tenant, a third party, or imported data**, such as connectors, webhooks, and embeds. Operator-configured infrastructure endpoints (SES, S3/R2, SMTP, Secret Manager, Sentry and OTel exporters) are exempt, though a task may still route one through the guard, as #66 does for SES. Their SDKs are listed in `INFRASTRUCTURE_MODULES` in the root [`eslint.config.js`](../../eslint.config.js) ([`tactus/no-raw-http`](../../tooling/eslint-plugin-tactus/docs/rules/no-raw-http.md)).

The guard covers our own code. A compromised app process can bypass any in-process control; network egress rules are infrastructure work (#44). Self-hosters who need to reach private addresses aren't supported.

## Usage

Make one client per purpose, built once in the composition root with that purpose's limits:

```ts
import { createGuardedClient } from '@tactus/http-guard';

const webhooks = createGuardedClient({
  timeoutMs: 10_000, // total, across redirects and the body; 1..300_000
  connectTimeoutMs: 5_000, // per connection attempt; 1..60_000; default 10_000
  maxResponseBytes: 64 * 1024, // decoded bytes; 1..1_073_741_824
  maxRedirects: 3, // 0..10
  userAgent: 'Tactus-Webhooks/1.0', // non-empty printable ASCII
});

const response = await webhooks.fetch(url, { method: 'POST', body, signal });
```

`createGuardedClient` throws `RangeError` for an option out of range. `fetch()` takes a string, `URL`, or `Request`, and the usual `RequestInit`, with these differences:

- `body` is a string, `Uint8Array`, `URLSearchParams`, or null, so it can be replayed on a redirect. Anything else, including a stream, is `unsupported_body`, as is a body on a `GET` or `HEAD`. A `Request`'s body is read into memory first.
- `integrity` is refused with a `TypeError`: checking it would buffer the whole body, past the size cap.
- `User-Agent` is always the client's. `Host`, `Content-Length`, `Connection`, `Transfer-Encoding`, and the other connection headers are dropped.
- There's no cookie jar. Read `response.headers.getSetCookie()`.
- There's no HTTP/2, no retry, and no proxy: `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`, and `NODE_USE_ENV_PROXY` are ignored.

The result is a standard `Response` whose `url` is the final URL (without its fragment) and whose `redirected` is true if a redirect was followed. `GuardedClient` structurally satisfies the `GuardedHttp` interface of `@tactus/import` (#51).

## Rules, applied to every hop

1. **URL:** parsed by WHATWG `URL`, which normalizes decimal, octal, hex, and short IPv4 forms. A failure is `invalid_url`.
2. **Scheme:** `https:` only, or `blocked_scheme`.
3. **Userinfo:** a username or password is `credentials_in_url`.
4. **Host name** (lowercased, without trailing dots) is `blocked_host` if it is `localhost`; ends in `.localhost`, `.local`, `.internal` (which covers `metadata.google.internal`), `.home.arpa`, or `.localdomain`; or is a single label that isn't an IP literal.
5. **Addresses:** an IP literal is classified directly. A name is resolved once per hop, and **every** answer must be public, or the hop is `blocked_address`. No answer is `dns_failure`.
6. **Connect** to the vetted addresses only. The socket's lookup is answered from them, so a second DNS answer (rebinding) is never used. TLS verification and SNI still use the host name. A pooled connection may be reused for the same origin; it was vetted when it was opened.

### IPv4

| Blocked range | Why |
| --- | --- |
| `0.0.0.0/8` | "This network" |
| `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16` | Private (RFC 1918) |
| `100.64.0.0/10` | Carrier-grade NAT; also Alibaba's metadata server, `100.100.100.200` |
| `127.0.0.0/8` | Loopback |
| `169.254.0.0/16` | Link-local, including the metadata server `169.254.169.254` |
| `192.0.0.0/24` | IETF protocol assignments |
| `192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24` | Documentation |
| `192.88.99.0/24` | 6to4 relay anycast |
| `198.18.0.0/15` | Benchmarking |
| `224.0.0.0/4` | Multicast |
| `240.0.0.0/4` | Reserved, including `255.255.255.255` |

Every other IPv4 address is public. That includes Azure's `168.63.129.16`, so a deployment on Azure would need a rule for it.

### IPv6

IPv6 is an allowlist: global unicast, minus special ranges. Forms that embed an IPv4 address are blocked outright, never unwrapped.

| Range | Verdict |
| --- | --- |
| Outside `2000::/3` | Blocked: `::`, `::1`, `::/96` (IPv4-compatible), `::ffff:0:0/96` (IPv4-mapped), `64:ff9b::/96` and `64:ff9b:1::/48` (NAT64), `100::/64`, `fc00::/7` (unique local, including `fd00:ec2::254`), `fe80::/10`, `fec0::/10`, `ff00::/8` |
| `2001::/23` | Blocked: IETF protocol assignments, including Teredo |
| `2001:db8::/32`, `3fff::/20` | Blocked: documentation |
| `2002::/16` | Blocked: 6to4 |
| `5f00::/16` | Blocked: SRv6 SIDs (outside `2000::/3` anyway) |
| The rest of `2000::/3` | Public |

`classifyAddress(address)` returns `{ kind: 'public' }`, `{ kind: 'blocked', range }`, or `{ kind: 'invalid' }` (not an IP address, or one with a zone ID), and never throws. `range` is the matching row's CIDR; an address outside `2000::/3` that none of the CIDRs above names gets `'outside 2000::/3'`.

## Redirects

For 301, 302, 303, 307, and 308 with a `Location`:

- `redirect: 'follow'` (the default) applies every rule again to the new URL. More than `maxRedirects` hops is `too_many_redirects`.
- `redirect: 'manual'` returns the 3xx response as it is, with `Location` and `Set-Cookie` readable. Connectors that manage cookies use this.
- `redirect: 'error'` is `redirect_not_allowed`.

A 303 becomes a `GET` with no body (a `HEAD` stays), as does a `POST` on 301 or 302; the body headers go with it. 307 and 308 keep the method and body. On a cross-origin hop, `Authorization`, `Proxy-Authorization`, and `Cookie` are removed. A credential in any other header (an API key, say) is sent on, so use `redirect: 'manual'` or `'error'` with one.

## Limits and timeouts

- A `Content-Length` over `maxResponseBytes` is `response_too_large` before the body is read (except for `HEAD` and bodyless statuses). Otherwise the body stream counts decoded bytes, after gzip, deflate, br, or zstd, and errors once they would pass the cap.
- `timeoutMs` covers everything from the start of the request, including DNS, until the body ends or errors, across all hops. Read the body promptly. Past it, the request or the stream rejects with `timeout`.
- Your own `signal` is combined with it, and aborting keeps your reason (an `AbortError` by default).

## Errors

Everything the guard refuses or that fails on the network is a `GuardError` (an `AppError`) with a `code`, the `origin` (`scheme://host[:port]`, if there is one), the `hop` (0 for the first request), and sometimes a `syscode` such as `ECONNREFUSED`. Codes: `invalid_url`, `blocked_scheme`, `credentials_in_url`, `blocked_host`, `blocked_address`, `dns_failure`, `connect_failed` (any other network or protocol failure), `too_many_redirects`, `redirect_not_allowed`, `response_too_large`, `timeout`, `unsupported_body`.

Messages are fixed, and there's no `cause`: a `GuardError` never holds a URL's path, query, fragment, or credentials, a response body, or an underlying error, which could quote any of them. Treat URLs as secrets in your own logs too. The other errors are your own abort reason, and a `TypeError` for an invalid header or `integrity`.

## `checkUrl()`: subscribe-time checks

`await checkUrl(url)` applies rules 1–5, including DNS, without connecting, and throws the same `GuardError`. Use it when a webhook URL is saved ([ADR-028](../../docs/technical-design.md#adr-028-public-api-auth-and-webhooks-accepted-2026-10-11), invariant 28). Delivery must still go through a guarded client, because DNS answers change.

## Testing

`@tactus/http-guard/testing` is for tests only; lint bans it everywhere but `*.test.ts` and `src/fixtures/`. It's the same client with three switches:

```ts
import { createTestGuardedClient } from '@tactus/http-guard/testing';

const client = createTestGuardedClient({
  ...limits,
  allowHttp: true, // http: as well as https:
  allowLoopbackPorts: [port], // exactly 127.0.0.1:<port> and [::1]:<port>
  resolve: async () => [{ address: '127.0.0.1', family: 4 }], // replaces DNS, once per hop
});
```

Every other address, loopback port, and host name is still refused.

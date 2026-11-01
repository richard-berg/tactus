# @tactus/api-client

A typed client for the Tactus API ([ADR-003](../../docs/technical-design.md#adr-003-api-hono--zod-openapi-on-node-lts-api-first), [ADR-028](../../docs/technical-design.md#adr-028-public-api-auth-and-webhooks-accepted-2026-10-11)). The web and native apps use it, and so can third parties: the API they call is the same one.

```ts
import { createApiClient, type Problem } from '@tactus/api-client';

const api = createApiClient({ baseUrl: 'https://jointactus.com' });

const { data, error } = await api.GET('/api/v1/health');
if (error) {
  // An RFC 9457 problem. Localize from error.type and error.errors[].code, never title or detail.
  report(error satisfies Problem);
} else {
  data.status; // 'ok'
}
```

- `baseUrl` is just the origin. Spec paths already start with `/api/v1`.
- `fetch` replaces the global `fetch`, for example to call an app in process: `fetch: (request) => app.fetch(request)`.
- `headers` are sent with every request.
- The client is [`openapi-fetch`](https://openapi-ts.dev/openapi-fetch/)'s `Client<paths>`. The package also exports the generated `paths` and `components` types, and `Problem`.

## Generated files

These files are generated from `apps/api`. Don't edit them:

- [`openapi.json`](openapi.json): the OpenAPI 3.1 spec, also exported as `@tactus/api-client/openapi.json`.
- [`src/generated/schema.ts`](src/generated/schema.ts): its types, from [`openapi-typescript`](https://openapi-ts.dev/).

To regenerate both after changing a route or schema, run:

```sh
pnpm --filter @tactus/api generate:openapi
```

A test in `apps/api` fails if either file is stale.

## License

MIT (see [LICENSE](LICENSE)), unlike the rest of the repository, so that third parties can embed the client. It isn't published to npm yet.

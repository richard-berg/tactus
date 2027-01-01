---
name: tactus-route
description: Checklist for adding an HTTP API operation in apps/api (createRoute, problem responses, OpenAPI conventions, client regeneration). Use whenever a spec adds or changes an endpoint.
---

# Adding an API route

Reference: `apps/api/README.md`, sections "Adding a route", "Problems", and "Regenerating the client".

1. **Contract first:** write the request and response Zod schemas (from `@hono/zod-openapi`'s `z`) before the handler.
2. For platform routes use `createRoute({ method, path: '/api/v1/…', operationId: 'camelCase', tags: [...], summary, request, responses: okResponses(schema, 'Description.') })`.
   - For tenant routes use `createOrgRoute()`, a path starting with `ORG_PATH_PREFIX` and `request: { params: OrgParams }`. Extend `OrgParams` for additional path parameters.
   - The path always starts with `/api/v1/`. `operationId` is unique camelCase. Use `jsonBody(schema)` for a required JSON request body.
   - `okResponses` includes the standard problem responses. For other success codes, spread `problemResponses` into the response map and use `jsonContent(schema)` for JSON content.
   - Don't pass a per-route validation hook.
3. **Handler:** writes go through `runCommand(pool, ctx, command, input)`, reads through `withReadTransaction(pool, ctx, fn)`. A route never writes with Drizzle directly.
4. **Errors map to problems automatically** (`CommandRejected` → 409/422 `command-rejected`, etc.). Another org's resource is **404**.
5. Regenerate: `pnpm --filter @tactus/api generate:openapi`. Commit `packages/api-client/openapi.json` and `src/generated/schema.ts`. Never edit them by hand.
6. Tests: the spec-conventions test runs automatically. Add request tests for success, validation (422), and cross-tenant (404).
7. `pnpm verify`.

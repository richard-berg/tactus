// Builds packages/api-client's committed files from the app's spec. Dev-time only: it imports
// devDependencies, so the build leaves it out.
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { FixedClock, Temporal } from '@tactus/clock';
import { createLogger, redactionPolicy } from '@tactus/observability';
import openapiTS, { astToString, QUESTION_TOKEN } from 'openapi-typescript';
import { format, resolveConfig } from 'prettier';
import { setup } from '../fixtures/app.ts';
import { createApp } from '../app.ts';
import { openApiDocument } from '../openapi.ts';

export const REGENERATE_COMMAND = 'pnpm --filter @tactus/api generate:openapi';

const CLIENT_DIR = new URL('../../../../packages/api-client/', import.meta.url);
export const OPENAPI_JSON_PATH = fileURLToPath(
  new URL('openapi.json', CLIENT_DIR),
);
export const SCHEMA_TS_PATH = fileURLToPath(
  new URL('src/generated/schema.ts', CLIENT_DIR),
);

const BANNER = `// Generated from apps/api by \`${REGENERATE_COMMAND}\`. Do not edit.\n\n`;

/** The production spec: an app with no routes beyond the ones createApp registers. */
export function productionSpec(): ReturnType<typeof openApiDocument> {
  const clock = new FixedClock(Temporal.Instant.fromEpochMilliseconds(0));
  const logger = createLogger({
    clock,
    policy: redactionPolicy([]),
    destination: { write: () => undefined },
  });
  return openApiDocument(createApp({ ...setup().deps, clock, logger }));
}

/** `openapi.json` and `schema.ts` exactly as committed: Prettier-formatted with the repo's config. */
export async function clientFiles(spec: object): Promise<{
  openapiJson: string;
  schemaTs: string;
}> {
  const openapiJson = await format(JSON.stringify(spec, null, 2), {
    ...(await resolveConfig(OPENAPI_JSON_PATH)),
    filepath: OPENAPI_JSON_PATH,
  });
  const types = astToString(
    await openapiTS(spec as never, {
      // This named request is outside requestBody in the document. Allow the
      // server to fill in Monday defaults while preserving response guarantees.
      transformProperty(property, schema, { path }) {
        if (
          schema.default !== undefined &&
          path?.startsWith(
            '#/components/schemas/CreateImportSource.monday/config/',
          )
        )
          return { ...property, questionToken: QUESTION_TOKEN };
      },
    }),
  );
  const schemaTs = await format(BANNER + types, {
    ...(await resolveConfig(SCHEMA_TS_PATH)),
    filepath: SCHEMA_TS_PATH,
  });
  return { openapiJson, schemaTs };
}

/** One message per committed file that differs from what the generator produces now. */
export function checkClientDrift(
  generated: { openapiJson: string; schemaTs: string },
  committed: { openapiJson: string; schemaTs: string },
): string[] {
  const stale: string[] = [];
  if (
    !isDeepStrictEqual(
      parse(generated.openapiJson),
      parse(committed.openapiJson),
    )
  ) {
    stale.push(
      `packages/api-client/openapi.json is stale. Run \`${REGENERATE_COMMAND}\`.`,
    );
  }
  if (generated.schemaTs !== committed.schemaTs) {
    stale.push(
      `packages/api-client/src/generated/schema.ts is stale. Run \`${REGENERATE_COMMAND}\`.`,
    );
  }
  return stale;
}

function parse(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
}

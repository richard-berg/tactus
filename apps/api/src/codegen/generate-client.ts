// Regenerates packages/api-client/openapi.json and src/generated/schema.ts:
// `pnpm --filter @tactus/api generate:openapi`.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  clientFiles,
  OPENAPI_JSON_PATH,
  productionSpec,
  SCHEMA_TS_PATH,
} from './client-files.ts';

const { openapiJson, schemaTs } = await clientFiles(productionSpec());
await mkdir(dirname(SCHEMA_TS_PATH), { recursive: true });
await writeFile(OPENAPI_JSON_PATH, openapiJson);
await writeFile(SCHEMA_TS_PATH, schemaTs);

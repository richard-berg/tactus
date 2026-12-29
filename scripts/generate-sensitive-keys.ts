// Run `pnpm generate:sensitive-keys` after changing sensitive columns (ADR-017).
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { schema, sensitiveColumns, type SensitiveColumn } from '@tactus/db';
import { format, resolveConfig } from 'prettier';

export const SENSITIVE_KEYS_PATH = fileURLToPath(
  new URL('../apps/web/src/generated/sensitive-keys.json', import.meta.url),
);

export async function sensitiveKeysJson(
  columns: readonly SensitiveColumn[] = sensitiveColumns(schema),
): Promise<string> {
  // Redaction matches either spelling regardless of table. Sort complete pairs
  // without relying on locale, table order or schema export order.
  const pairs = columns.map(({ key, name }) => JSON.stringify({ key, name }));
  const unique = [...new Set(pairs)].sort();
  return format(`[${unique.join(',')}]`, {
    ...(await resolveConfig(SENSITIVE_KEYS_PATH)),
    filepath: SENSITIVE_KEYS_PATH,
  });
}

if (import.meta.main) {
  await mkdir(dirname(SENSITIVE_KEYS_PATH), { recursive: true });
  await writeFile(SENSITIVE_KEYS_PATH, await sensitiveKeysJson());
}

// Writes the source catalog from the `defineMessages()` calls in src/ with @formatjs/cli.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const CATALOG = join(ROOT, 'src/i18n/messages/en.json');

export function formatjs(args: string[]): string {
  const manifest = createRequire(import.meta.url).resolve(
    '@formatjs/cli/package.json',
  );
  return execFileSync(
    process.execPath,
    [join(dirname(manifest), 'bin/formatjs'), ...args],
    { cwd: ROOT, encoding: 'utf8' },
  );
}

export function extractCatalog(outFile: string = CATALOG): void {
  formatjs([
    'extract',
    'src/**/*.{ts,tsx}',
    '--ignore',
    'src/**/*.test.{ts,tsx}',
    '--out-file',
    outFile,
    '--throws',
  ]);
}

if (import.meta.main) extractCatalog();

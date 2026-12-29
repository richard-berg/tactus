// The scripts suite also runs for changes to apps that don't depend on @tactus/mail.
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

test('only mail and application composition roots reference raw transport factories', async () => {
  const repo = fileURLToPath(new URL('../', import.meta.url));
  const failures: string[] = [];
  const found: string[] = [];
  async function scan(dir: string) {
    for (const file of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, file.name);
      if (
        file.isDirectory() &&
        !['node_modules', 'dist', 'coverage', '.turbo', '.git'].includes(
          file.name,
        )
      )
        await scan(path);
      if (!file.isFile() || !/\.[cm]?[jt]sx?$/.test(file.name)) continue;
      const name = relative(repo, path).replaceAll('\\', '/');
      if (
        !/\bcreate(?:Ses|Smtp)?MailProvider\b/.test(
          await readFile(path, 'utf8'),
        )
      )
        continue;
      found.push(name);
      if (
        !name.startsWith('packages/mail/src/') &&
        !/^apps\/[^/]+\/src\/main\.ts$/.test(name) &&
        name !== 'apps/api/src/worker.ts'
      )
        failures.push(name);
    }
  }
  for (const root of ['apps', 'packages', 'scripts', 'tooling'])
    await scan(join(repo, root));
  expect(found).toContain('apps/api/src/main.ts');
  expect(found).toContain('packages/mail/src/smtp.ts');
  expect(failures).toEqual([]);
});

import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';

import { setup } from './fixtures/app.ts';
import { openApiDocument, specOperations } from './openapi.ts';

function undocumentedRoutes(app: ReturnType<typeof setup>['app']) {
  const covered = new Set([
    'GET /api/v1/openapi.json',
    'GET /api/docs',
    'GET /api/docs/assets/{file}',
    // #124 is HTML, registered only after the preview mail safety checks.
    'GET /dev/mail',
  ]);
  for (const { where } of specOperations(openApiDocument(app)))
    covered.add(where);
  return app.routes
    .filter(({ method }) => method !== 'ALL')
    .map(({ method, path }) => `${method} ${path.replace(/:(\w+)/g, '{$1}')}`)
    .filter((route) => !covered.has(route));
}

test('every API handler is in the spec or serves the spec and docs', () => {
  expect(undocumentedRoutes(setup().app)).toEqual([]);
});

test('route coverage rejects a handler missing from the spec', () => {
  const { app } = setup();
  app.get('/api/v1/orgs/:orgId/hidden', (c) => c.body(null, 204));
  expect(undocumentedRoutes(app)).toEqual(['GET /api/v1/orgs/{orgId}/hidden']);
});

const SRC = fileURLToPath(new URL('.', import.meta.url));

async function sources(): Promise<{ file: string; text: string }[]> {
  const entries = await readdir(SRC, { recursive: true, withFileTypes: true });
  const files = entries
    .filter(
      (e) =>
        e.isFile() && e.name.endsWith('.ts') && !e.name.endsWith('.test.ts'),
    )
    .map((e) => join(e.parentPath, e.name));
  return Promise.all(
    files.map(async (path) => ({
      file: relative(SRC, path).replaceAll('\\', '/'),
      text: await readFile(path, 'utf8'),
    })),
  );
}

/** Each top-level declaration: from a column-0 `const`/`let`/`var` up to the next column-0 line. */
function topLevelDeclarations(text: string): string[] {
  const declarations: string[] = [];
  let current: string[] | undefined;
  for (const line of text.split(/\r?\n/)) {
    if (/^\S/.test(line)) {
      if (current) declarations.push(current.join('\n'));
      current = /^(export\s+)?(const|let|var)\s/.test(line)
        ? [line]
        : undefined;
    } else {
      current?.push(line);
    }
  }
  if (current) declarations.push(current.join('\n'));
  return declarations;
}

const STATEFUL =
  /\b(createApp|createLogger|createAdaptorServer|startServer)\s*\(|new\s+(SystemClock|FixedClock|OpenAPIHono|Hono)\b/;

describe('module-level state', () => {
  test('no source file holds a module-level clock, logger, server, or app', async () => {
    const found = (await sources()).flatMap(({ file, text }) =>
      topLevelDeclarations(text)
        .filter((d) => STATEFUL.test(d))
        .map((d) => `${file}: ${d.split('\n')[0] ?? ''}`),
    );
    expect(found).toEqual([]);
  });

  test('only the composition roots construct SystemClock', async () => {
    const found = (await sources())
      .filter(({ text }) => /new\s+SystemClock\b/.test(text))
      .map(({ file }) => file);
    // instrument.ts runs before main.ts, and logs its own fatal record (#50).
    // Each standalone database CLI (#45, #48, #49) is also a composition root.
    expect(found.sort()).toEqual([
      'bin/db-bootstrap.ts',
      'bin/dev-mail-setup.ts',
      'bin/migrate.ts',
      'bin/verify-restore.ts',
      'instrument.ts',
      'main.ts',
      'worker.ts',
    ]);
  });

  test('the check sees a module-level app', () => {
    expect(
      topLevelDeclarations(
        'import x from "y";\nexport const app = createApp({\n  clock,\n});\nfunction f() {\n  const ok = createApp(deps);\n}\n',
      ).filter((d) => STATEFUL.test(d)),
    ).toHaveLength(1);
  });
});

/** Only the worker entrypoint (#156) may build a `system` actor (#114, C5). */
const SYSTEM_ACTOR_ENTRYPOINT = 'worker.ts';

/**
 * Files that import `@tactus/commands/system` other than the worker entrypoint, or that write the
 * literal `kind: 'system'` anywhere. Paths are relative to apps/api/src/.
 */
export function systemActorViolations(
  files: { file: string; text: string }[],
): string[] {
  return files
    .filter(
      ({ file, text }) =>
        (file !== SYSTEM_ACTOR_ENTRYPOINT &&
          /['"`]@tactus\/commands\/system['"`]/.test(text)) ||
        /\bkind['"`]?\s*:\s*['"`]system['"`]/.test(text),
    )
    .map(({ file }) => file);
}

describe('the system actor (#114)', () => {
  test('no request path can build a system actor', async () => {
    expect(systemActorViolations(await sources())).toEqual([]);
  });

  test('the check accepts only the worker entrypoint, and no literal anywhere', () => {
    const importIt = "import { systemActor } from '@tactus/commands/system';";
    expect(
      systemActorViolations([
        { file: 'worker.ts', text: importIt },
        { file: 'routes/x.ts', text: importIt },
        { file: 'jobs/x.ts', text: importIt },
        {
          file: 'routes/y.ts',
          text: "const actor = { kind: 'system', purpose: 'seed.synthetic' };",
        },
        { file: 'routes/z.ts', text: 'const a = { "kind": "system" };' },
        {
          file: 'routes/dynamic.ts',
          text: "const m = await import('@tactus/commands/system');",
        },
        { file: 'routes/fine.ts', text: "const a = { kind: 'person' };" },
      ]),
    ).toEqual([
      'routes/x.ts',
      'jobs/x.ts',
      'routes/y.ts',
      'routes/z.ts',
      'routes/dynamic.ts',
    ]);
  });
});

/** `@tactus/synthetic` seeds as a system actor and goes live with no gates (#41), so nothing here may. */
const importsSynthetic = (text: string) =>
  /['"`]@tactus\/synthetic['"`/]|packages\/synthetic\//.test(text);

describe('the synthetic org generator (#41)', () => {
  test('no source file imports it, the worker included', async () => {
    const found = (await sources())
      .filter(({ text }) => importsSynthetic(text))
      .map(({ file }) => file);
    expect(found).toEqual([]);
  });

  test.each([
    "import { seedSyntheticOrgs } from '@tactus/synthetic';",
    "const m = await import('@tactus/synthetic');",
    "import { x } from '../../../packages/synthetic/src/index.ts';",
  ])('the check sees %s', (text) => {
    expect(importsSynthetic(text)).toBe(true);
  });
});

/** What `@tactus/commands/jobs` runs, it runs as a system actor, so only the worker may (#156). */
function jobRunnerViolations(files: { file: string; text: string }[]) {
  return files
    .filter(
      ({ file, text }) =>
        !['worker.ts', 'run-worker.ts'].includes(file) &&
        /['"`]@tactus\/commands\/jobs['"`]|run-worker\.ts/.test(text) &&
        !file.startsWith('fixtures/'),
    )
    .map(({ file }) => file);
}

describe('the job runner (#156)', () => {
  test('no request path can reach it', async () => {
    expect(jobRunnerViolations(await sources())).toEqual([]);
  });

  test('the check catches a route that imports it', () => {
    expect(
      jobRunnerViolations([
        {
          file: 'routes/x.ts',
          text: "import { createJobRunner } from '@tactus/commands/jobs';",
        },
        {
          file: 'routes/y.ts',
          text: "import { runWorker } from '../run-worker.ts';",
        },
        {
          file: 'run-worker.ts',
          text: "import { createJobRunner } from '@tactus/commands/jobs';",
        },
      ]),
    ).toEqual(['routes/x.ts', 'routes/y.ts']);
  });
});

import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';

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

  test('only main.ts constructs SystemClock', async () => {
    const found = (await sources())
      .filter(({ text }) => /new\s+SystemClock\b/.test(text))
      .map(({ file }) => file);
    expect(found).toEqual(['main.ts']);
  });

  test('the check sees a module-level app', () => {
    expect(
      topLevelDeclarations(
        'import x from "y";\nexport const app = createApp({\n  clock,\n});\nfunction f() {\n  const ok = createApp(deps);\n}\n',
      ).filter((d) => STATEFUL.test(d)),
    ).toHaveLength(1);
  });
});

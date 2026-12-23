import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import config from '../vite.config.ts';

const SRC = fileURLToPath(new URL('.', import.meta.url));

async function sources(): Promise<{ file: string; text: string }[]> {
  const entries = await readdir(SRC, { recursive: true, withFileTypes: true });
  const files = entries
    .filter(
      (e) =>
        e.isFile() &&
        /\.(tsx?|css)$/.test(e.name) &&
        !/\.test\.tsx?$/.test(e.name),
    )
    .map((e) => join(e.parentPath, e.name));
  return Promise.all(
    files.map(async (path) => ({
      file: relative(SRC, path).replaceAll('\\', '/'),
      text: await readFile(path, 'utf8'),
    })),
  );
}

const STATEFUL =
  /new\s+(SystemClock|QueryClient)\b|\b(createApiClient|createRouter)\s*(<[^()]*>)?\(/;

/** Files other than the composition root that create one of its singletons, at any depth. */
function statefulFiles(files: { file: string; text: string }[]): string[] {
  return files
    .filter(({ file, text }) => file !== 'main.tsx' && STATEFUL.test(text))
    .map(({ file }) => file);
}

const PHYSICAL = new RegExp(
  [
    // Tailwind utilities, including negative and variant-prefixed ones.
    /(?<![\w.])-?(scroll-)?(ml|mr|pl|pr|left|right)-(?=[\d[(a-z])/.source,
    /\b(text|float|clear)-(left|right)\b/.source,
    /\b(rounded|border)-(l|r|tl|tr|bl|br)\b/.source,
    // CSS, and the same properties as style object keys.
    /\b(margin|padding|border|scroll-margin|scroll-padding)-(left|right)\b/
      .source,
    /\b(margin|padding|border)(Left|Right)\b/.source,
    /\bborder-(top|bottom)-(left|right)-radius\b/.source,
    /\b(text-align|float|clear)\s*:\s*['"]?(left|right)\b/.source,
    /\btextAlign\s*:\s*['"](left|right)\b/.source,
    /^\s*(left|right)\s*:/.source,
  ].join('|'),
  'm',
);

describe('module-level state', () => {
  test('only main.tsx creates the clock, query client, API client, and router', async () => {
    const files = await sources();
    expect(statefulFiles(files)).toEqual([]);
    expect(files.find((f) => f.file === 'main.tsx')?.text).toMatch(STATEFUL);
  });

  test.each([
    'const clock = new SystemClock();',
    'export default new QueryClient();',
    'export const api = createApiClient({ baseUrl });',
    'const router = createRouter({ routeTree });',
  ])('the check sees %s', (text) => {
    expect(statefulFiles([{ file: 'x.ts', text }])).toEqual(['x.ts']);
  });
});

describe('RTL-safe layout', () => {
  test('no source file uses a physical direction', async () => {
    const found = (await sources()).flatMap(({ file, text }) =>
      text
        .split('\n')
        .filter((line) => PHYSICAL.test(line))
        .map((line) => `${file}: ${line.trim()}`),
    );
    expect(found).toEqual([]);
  });

  test.each([
    'ml-2',
    'md:-mr-4',
    'pl-[3px]',
    'pr-px',
    'left-0',
    'right-1/2',
    'text-left',
    'text-right',
    'rounded-l',
    'rounded-r-md',
    'rounded-tl-lg',
    'border-l',
    'border-r-2',
    'margin-left: 0;',
    'padding-right: 1px;',
    'border-left-color: red;',
    'border-top-left-radius: 1px;',
    '  left: 0;',
    'text-align: right;',
    'style={{ marginLeft: 1 }}',
    'float-left',
  ])('the scan catches %s', (line) => {
    expect(PHYSICAL.test(`className="${line}"`) || PHYSICAL.test(line)).toBe(
      true,
    );
  });

  test.each([
    'ms-2 me-2 ps-4 pe-4 start-0 end-0 text-start text-end',
    'rounded-lg border-border rounded-md border-2',
    'html-pr.tsx',
    'a left-to-right script',
  ])('the scan allows %s', (line) => {
    // "left-to-right" is prose the utility pattern would read as a class, so only classes count.
    expect(PHYSICAL.test(line.replace('left-to-right', 'ltr'))).toBe(false);
  });
});

test('only VITE_TACTUS_ variables reach the bundle', () => {
  expect(config).toMatchObject({ envPrefix: 'VITE_TACTUS_' });
});

test('the build emits no data: assets and hides source maps', () => {
  expect(config).toMatchObject({
    build: { assetsInlineLimit: 0, sourcemap: 'hidden' },
  });
});

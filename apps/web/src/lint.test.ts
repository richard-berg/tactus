import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { expect, test } from 'vitest';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
// Type-aware linting needs a file the TypeScript project knows, so the snippet borrows one.
const FILE = fileURLToPath(new URL('./main.tsx', import.meta.url));
// In CI, typescript-eslint's single-run optimization builds a program from disk. Our snippets
// differ from those files, so it then loads the web project again. Use the project service directly.
const eslint = new ESLint({
  cwd: ROOT,
  overrideConfig: {
    languageOptions: {
      parserOptions: { disallowAutomaticSingleRunInference: true },
    },
  },
});

test('the web lint block bans Date, the system clock, console, raw HTML, and literal strings', async () => {
  const code = `
    import { Temporal } from '@tactus/clock';
    export const a = new Date();
    export const b = Temporal.Now.instant();
    console.log(a, b);
    export function C(props: { html: string; el: HTMLElement }) {
      props.el.innerHTML = props.html;
      props.el['innerHTML'] = props.html;
      return <div dangerouslySetInnerHTML={{ __html: props.html }}>Hello</div>;
    }
    export const d = { dangerouslySetInnerHTML: { __html: '' } };
    Promise.resolve();
  `;
  const [result] = await eslint.lintText(code, { filePath: FILE });
  const at = (line: number) =>
    (result?.messages ?? [])
      .filter((m) => m.line === line)
      .map((m) => m.ruleId);
  expect(at(3)).toContain('tactus/no-date');
  expect(at(4)).toContain('tactus/no-system-clock');
  expect(at(5)).toContain('no-console');
  expect(at(7)).toContain('no-restricted-properties');
  expect(at(8)).toContain('no-restricted-properties');
  expect(at(9)).toContain('no-restricted-syntax');
  expect(at(9)).toContain('formatjs/no-literal-string-in-jsx');
  expect(at(11)).toContain('no-restricted-syntax');
  // Verify the in-memory snippet still runs through type-aware rules.
  expect(at(12)).toContain('@typescript-eslint/no-floating-promises');
}, 60_000);

// Flat config replaces a rule's options instead of merging them, so one `no-restricted-syntax` ban
// can silently switch off another (#20's and the web block's).
test.each([
  ['./main.tsx', ['raw-html', 'testing-import']],
  ['./problems.test.tsx', ['raw-html', 'testing-import']],
  // Tests may import the guarded client's test entry point, and still may not inject raw HTML.
  ['./app/health.test.ts', ['raw-html']],
])(
  'every no-restricted-syntax ban that applies to %s holds',
  async (path, expected) => {
    const code = `
      export const a = { dangerouslySetInnerHTML: { __html: '' } };
      export const b = () => import('@tactus/http-guard/testing');
    `;
    const [result] = await eslint.lintText(code, {
      filePath: fileURLToPath(new URL(path, import.meta.url)),
    });
    const found = (result?.messages ?? [])
      .filter((m) => m.ruleId === 'no-restricted-syntax')
      .map((m) =>
        m.message.includes('dangerouslySetInnerHTML')
          ? 'raw-html'
          : 'testing-import',
      );
    expect(found.sort()).toEqual(expected);
  },
  60_000,
);

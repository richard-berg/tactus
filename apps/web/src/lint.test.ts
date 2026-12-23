import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { expect, test } from 'vitest';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
// Type-aware linting needs a file the TypeScript project knows, so the snippet borrows one.
const FILE = fileURLToPath(new URL('./main.tsx', import.meta.url));

test('the web lint block bans Date, the system clock, console, raw HTML, and literal strings', async () => {
  const eslint = new ESLint({ cwd: ROOT });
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
}, 60_000);

import tseslint from 'typescript-eslint';
import tactus from '../index.ts';
import { runRule } from '../rule-tester.ts';
import rule from './no-disable.ts';

const disable = { messageId: 'disable' };
const disableAll = { messageId: 'disableAll' };

// Directives that cover their own comment hide this rule's report; hard-rules.test.ts covers them.
runRule(
  'no-disable',
  rule,
  {
    valid: [
      '// eslint-disable-next-line @typescript-eslint/no-explicit-any\nlet x: any;',
      '/* eslint-disable no-console -- CLI output */',
      '// eslint-disable-line no-console',
      '/* eslint no-console: off */',
      '/* eslint-enable */',
      '// mentions tactus/no-date in prose',
      '// eslint is great; tactus/no-date too',
    ],
    invalid: [
      {
        code: '// eslint-disable-next-line tactus/no-date\nnew Date();',
        errors: [disable],
      },
      {
        code: 'new Date(); // eslint-disable-line tactus/no-date',
        errors: [disable],
      },
      { code: '/* eslint-disable tactus/no-raw-http */', errors: [disable] },
      {
        code: '/* eslint-disable no-console, tactus/no-raw-sql -- needed */',
        errors: [disable],
      },
      { code: '/* eslint tactus/no-system-clock: off */', errors: [disable] },
      {
        code: '/* eslint no-console: off, tactus/no-date: 0 */',
        errors: [disable],
      },
      { code: '/* eslint-disable tactus/no-disable */', errors: [disable] },
      { code: '// eslint-disable-next-line\nfetch(u);', errors: [disableAll] },
    ],
  },
  { plugins: { tactus, '@typescript-eslint': tseslint.plugin } },
);

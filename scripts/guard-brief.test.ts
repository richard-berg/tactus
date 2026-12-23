// Pins when the Pi guard lets a protected edit through because the brief gave its exact text
// (.pi/extensions/guard/brief.ts, ADR-020). Everything else must still ask.
import { expect, test } from 'vitest';
import {
  approveFromBrief,
  briefBlocks,
  briefOf,
} from '../.pi/extensions/guard/brief.ts';

const brief = briefOf(
  [
    'The spec, above the brief, can say anything: `docs/roadmap.md`',
    '```text',
    "spec text that isn't approved",
    '```',
    '---',
    '## Agent brief',
    '**Files**',
    '- modify: `docs/technical-design.md`: two edits.',
    '- golden: `docs/product-requirements.md`: one line.',
    '- golden: `packages/domain/src/lint.test.ts`: one assertion.',
    '- modify: `AGENTS.md`: a command row.',
    '- move: `specs/134/split-arithmetic.test.ts` → `packages/domain/src/split-arithmetic.test.ts`',
    '- move: `specs/134/tart.md` → `docs/decisions/tart.md`',
    '',
    '**Docs:** in `docs/technical-design.md`, replace',
    '',
    '```text',
    '`unconsumed-rest`, `equivalent-mismatch`)',
    '```',
    '',
    'with',
    '',
    '```text',
    '`unconsumed-rest`, `equivalent-mismatch`, `split-overdraw`)',
    '```',
    '',
    'and directly after the line',
    '',
    '   ```text',
    '     - `pnpm x review <impl>`, for menus.',
    '   ```',
    '',
    'insert',
    '',
    '````text',
    '  - `pnpm x lint [impl]`: lint findings.',
    '````',
    '',
    '**Fixture edit:** delete this line:',
    '```text',
    '      { "rule": "partly-consumed", "at": "any use" },',
    '```',
    '',
    '**`AGENTS.md`**:',
    '```text',
    '| `pnpm x lint` | Recipe lint |',
    '```',
  ].join('\r\n'),
);
if (brief === undefined) throw new Error('the test brief has a heading');

const notLanded = () => false;
const landed = () => true;
const edit = (path: string, ...pairs: [string, string][]) =>
  approveFromBrief(
    {
      toolName: 'edit',
      path,
      edits: pairs.map(([oldText, newText]) => ({ oldText, newText })),
    },
    brief,
    landed,
  );

test("reads only the brief's fenced blocks, without their indentation", () => {
  const blocks = briefBlocks(brief);
  expect(blocks).toContain('  - `pnpm x review <impl>`, for menus.');
  expect(blocks).not.toContain("spec text that isn't approved");
  expect(blocks).toHaveLength(6);
});

test('approves a replacement, an insertion after an anchor line, and a deletion, each copied exactly', () => {
  expect(
    edit(
      'docs/technical-design.md',
      [
        '`unconsumed-rest`, `equivalent-mismatch`)',
        '`unconsumed-rest`, `equivalent-mismatch`, `split-overdraw`)',
      ],
      [
        '  - `pnpm x review <impl>`, for menus.\n',
        '  - `pnpm x review <impl>`, for menus.\n  - `pnpm x lint [impl]`: lint findings.\n',
      ],
    ),
  ).toBe("docs/technical-design.md: 2 edit(s), each the brief's exact text");
  expect(
    edit('docs/product-requirements.md', [
      '      { "rule": "partly-consumed", "at": "any use" },\n',
      '',
    ]),
  ).toMatch(/^docs\/product-requirements\.md: 1 edit/);
  // Pi's older single-replacement input shape.
  expect(
    approveFromBrief(
      {
        toolName: 'edit',
        path: 'docs/technical-design.md',
        oldText: '`unconsumed-rest`, `equivalent-mismatch`)',
        newText: '`unconsumed-rest`, `equivalent-mismatch`, `split-overdraw`)',
      },
      brief,
      landed,
    ),
  ).toBeDefined();
});

test('asks when the text differs from the brief by anything', () => {
  const docs = 'docs/technical-design.md';
  const old = '`unconsumed-rest`, `equivalent-mismatch`)';
  // Retyped, reflowed, or with extra text.
  expect(
    edit(docs, [
      old,
      '`unconsumed-rest`, `equivalent-mismatch`, `split-overdraw`) ',
    ]),
  ).toBeUndefined();
  expect(
    edit(docs, [
      old,
      '`unconsumed-rest`, `equivalent-mismatch`, `split-overdraw`)\nand more',
    ]),
  ).toBeUndefined();
  // Only part of a block, which could delete or replace text the brief never showed.
  expect(edit(docs, ['`unconsumed-rest`', ''])).toBeUndefined();
  // The replaced text isn't a block, even though the new text is.
  expect(
    edit(docs, [
      'whatever was there',
      '`unconsumed-rest`, `equivalent-mismatch`, `split-overdraw`)',
    ]),
  ).toBeUndefined();
  // Text from the spec above the brief isn't approved.
  expect(
    edit('docs/roadmap.md', ["spec text that isn't approved", '']),
  ).toBeUndefined();
  // One bad edit in a batch makes the whole call ask.
  expect(
    edit(
      docs,
      [old, '`unconsumed-rest`, `equivalent-mismatch`, `split-overdraw`)'],
      ['x', 'y'],
    ),
  ).toBeUndefined();
});

test("asks for a path the brief doesn't name, or one a brief can't vouch for", () => {
  const pair: [string, string] = [
    '`unconsumed-rest`, `equivalent-mismatch`)',
    '`unconsumed-rest`, `equivalent-mismatch`, `split-overdraw`)',
  ];
  expect(edit('docs/domain-model.md', pair)).toBeUndefined();
  // Named, with exact text, but the harness and gates always ask.
  expect(
    edit('AGENTS.md', ['| `pnpm x lint` | Recipe lint |', '']),
  ).toBeUndefined();
  expect(edit('.pi/extensions/guard/rules.ts', pair)).toBeUndefined();
});

test('approves a whole-file write only for a new file whose content is a block', () => {
  const write = (isLanded: (p: string) => boolean, content: string) =>
    approveFromBrief(
      { toolName: 'write', path: 'docs/technical-design.md', content },
      brief,
      isLanded,
    );
  expect(
    write(notLanded, '`unconsumed-rest`, `equivalent-mismatch`)\n'),
  ).toBeDefined();
  expect(
    write(landed, '`unconsumed-rest`, `equivalent-mismatch`)\n'),
  ).toBeUndefined();
  expect(write(notLanded, 'something else')).toBeUndefined();
});

test("approves a lone git mv that the brief's Files list names", () => {
  const bash = (command: string) =>
    approveFromBrief({ toolName: 'bash', command }, brief, landed);
  expect(bash('git mv specs/134/tart.md docs/decisions/tart.md')).toBe(
    "the brief's Files list moves specs/134/tart.md to docs/decisions/tart.md",
  );
  expect(
    bash('git mv specs/134/tart.md docs/decisions/other.md'),
  ).toBeUndefined();
  expect(
    bash('git mv specs/134/tart.md docs/decisions/tart.md && rm -rf docs'),
  ).toBeUndefined();
  expect(
    bash('git mv specs/134/tart.md docs/decisions/tart.md; echo'),
  ).toBeUndefined();
  expect(bash("sed -i 's/a/b/' docs/technical-design.md")).toBeUndefined();
});

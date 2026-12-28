// Unquoted YAML values containing a colon or hash can hide a domain guide.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

function markdownFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.md'))
    .map((name) => join(dir, name));
}

/** Frontmatter lines whose unquoted value YAML would misparse. */
export function unsafeLines(markdown: string): string[] {
  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(markdown)?.[1];
  if (block === undefined) return ['missing frontmatter'];
  return block.split(/\r?\n/).filter((line) => {
    const value = /^[\w-]+:\s*(.*)$/.exec(line)?.[1] ?? '';
    return !/^["']/.test(value) && /: | #/.test(value);
  });
}

test('flags unquoted values with ": " or " #", and allows quoted ones', () => {
  expect(unsafeLines('---\ndescription: Do it. Usage: /x\n---\n')).toEqual([
    'description: Do it. Usage: /x',
  ]);
  expect(unsafeLines('---\ndescription: "Do it. Usage: /x"\n---\n')).toEqual(
    [],
  );
  expect(unsafeLines('---\nname: a #b\n---\n')).toEqual(['name: a #b']);
});

test.each(markdownFiles('.agents/skills'))(
  '%s has parseable frontmatter',
  (file) => {
    expect(unsafeLines(readFileSync(file, 'utf8'))).toEqual([]);
  },
);

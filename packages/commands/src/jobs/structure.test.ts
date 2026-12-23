// Every defined task has one handler, every handler a defined task, and every cron is well formed
// (#156).
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { defineTask, isTaskDefinition, type TaskDefinition } from '../jobs.ts';
import {
  defineCron,
  defineTaskHandler,
  isCronHandler,
  jobRegistryProblems,
  type CronHandler,
} from './define.ts';
import { cronHandlers, taskHandlers } from './registry.ts';

const SRC = fileURLToPath(new URL('..', import.meta.url));

/** Every task and cron exported by a source file. */
async function defined() {
  const tasks: TaskDefinition[] = [];
  const crons: CronHandler[] = [];
  for (const path of await sourceFiles()) {
    const module = (await import(pathToFileURL(path).href)) as Record<
      string,
      unknown
    >;
    for (const value of Object.values(module)) {
      if (isTaskDefinition(value)) tasks.push(value);
      if (isCronHandler(value)) crons.push(value);
    }
  }
  return { tasks: [...new Set(tasks)], crons: [...new Set(crons)] };
}

/** The product's source files: what `defined()` imports. */
async function sourceFiles() {
  const entries = await readdir(SRC, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter(
      (path) =>
        !path.endsWith('.test.ts') && !path.includes(join(SRC, 'testing')),
    );
}

const DEFINERS = ['defineTask', 'defineCron'];

/** Whether `call` is the whole value of a top-level `export const`. */
function isExportedConst(call: ts.CallExpression): boolean {
  const declaration = call.parent;
  if (!ts.isVariableDeclaration(declaration)) return false;
  const list = declaration.parent;
  const statement = list.parent;
  return (
    (list.flags & ts.NodeFlags.Const) !== 0 &&
    ts.isVariableStatement(statement) &&
    ts.isSourceFile(statement.parent) &&
    (statement.modifiers ?? []).some(
      (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
    )
  );
}

/** Each `defineTask()` or `defineCron()` in `source` that no module export would show. */
function hiddenDefinitions(source: string): string[] {
  const problems: string[] = [];
  const report = (name: string) => {
    problems.push(`${name}() must be the value of an exported const`);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      // `defineTask()`, or `jobs.defineTask()` on a namespace import.
      const callee = ts.isPropertyAccessExpression(node.expression)
        ? node.expression.name
        : node.expression;
      const name = ts.isIdentifier(callee) ? callee.text : '';
      if (DEFINERS.includes(name) && !isExportedConst(node)) report(name);
    }
    // Under another name, its calls would go unseen.
    if (ts.isImportSpecifier(node) && node.propertyName) {
      const name = node.propertyName.text;
      if (DEFINERS.includes(name)) report(name);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile('x.ts', source, ts.ScriptTarget.Latest, true));
  return problems;
}

const noop = () => Promise.resolve();
const ping = defineTask('synthetic.ping', { parentId: z.uuid() });
const handled = defineTaskHandler(ping, noop);
const tick = defineCron({
  name: 'synthetic.tick',
  pattern: '0 7 * * *',
  handler: noop,
});

describe('the job registry', () => {
  test('matches the tasks and crons src/ defines', async () => {
    const { tasks, crons } = await defined();
    expect(
      jobRegistryProblems({
        tasks,
        taskHandlers,
        cronHandlers,
      }),
    ).toEqual([]);
    expect(crons.filter((cron) => !cronHandlers.includes(cron))).toEqual([]);
  });

  const problems = (
    input: Partial<Parameters<typeof jobRegistryProblems>[0]>,
  ) =>
    jobRegistryProblems({
      tasks: [ping],
      taskHandlers: [handled],
      cronHandlers: [tick],
      ...input,
    });

  test('passes a complete registry', () => {
    expect(problems({})).toEqual([]);
  });

  test('fails a task without a handler', () => {
    expect(problems({ taskHandlers: [] })).toEqual([
      'synthetic.ping: no handler',
    ]);
  });

  test('fails a handler for an undefined task', () => {
    expect(problems({ tasks: [] })).toEqual([
      'synthetic.ping: handler for a task that is not defined',
    ]);
  });

  test('fails two handlers, or two tasks with one name', () => {
    expect(problems({ taskHandlers: [handled, handled] })).toEqual([
      'synthetic.ping: more than one handler',
    ]);
    const other = defineTask('synthetic.ping', {});
    expect(problems({ tasks: [ping, other] })).toContain(
      'synthetic.ping: defined more than once',
    );
  });

  test('fails a duplicate cron name, or one a task has', () => {
    expect(problems({ cronHandlers: [tick, tick] })).toEqual([
      'synthetic.tick: more than one cron',
    ]);
    const clash = defineCron({
      name: 'synthetic.ping',
      pattern: '0 7 * * *',
      handler: noop,
    });
    expect(problems({ cronHandlers: [clash] })).toEqual([
      'synthetic.ping: a task and a cron share the name',
    ]);
  });

  test('fails a name too long for its system purpose', () => {
    // 'job.' and 61 characters is over the 64 a purpose may have.
    const long = defineTask(`synthetic.${'p'.repeat(51)}`, {});
    expect(
      problems({
        tasks: [long],
        taskHandlers: [defineTaskHandler(long, noop)],
        cronHandlers: [],
      }),
    ).toEqual([`${long.name}: job.<name> is not a valid system purpose`]);
  });

  test('refuses a malformed cron name or pattern at definition', () => {
    for (const bad of [
      { name: 'tick', pattern: '0 7 * * *' },
      { name: 'synthetic.tick', pattern: 'daily' },
    ]) {
      expect(() => defineCron({ ...bad, handler: noop })).toThrow();
    }
  });
});

// defined() sees only exports, so a definition that isn't one would never be checked.
describe('task and cron definitions', () => {
  test('are each an exported const in src/', async () => {
    const found = await Promise.all(
      (await sourceFiles()).map(async (path) =>
        hiddenDefinitions(await readFile(path, 'utf8')).map(
          (problem) => `${relative(SRC, path)}: ${problem}`,
        ),
      ),
    );
    expect(found.flat()).toEqual([]);
  });

  test('the check accepts exported consts, and comments', () => {
    expect(
      hiddenDefinitions(`
        // defineTask() in a comment
        export const a = defineTask('synthetic.a', {});
        export const b: CronHandler = defineCron({});
        export function defineTask(name: string) { return name; }
      `),
    ).toEqual([]);
  });

  for (const [name, source, problem] of [
    ['a local const', "const a = defineTask('synthetic.a', {});", 'defineTask'],
    ['a bare call', "defineTask('synthetic.a', {});", 'defineTask'],
    [
      'an argument',
      "export const h = defineTaskHandler(defineTask('synthetic.a', {}), f);",
      'defineTask',
    ],
    [
      'a property',
      "export const tasks = { a: defineTask('synthetic.a', {}) };",
      'defineTask',
    ],
    [
      'a call in a function',
      'export function f() { const c = defineCron({}); return c; }',
      'defineCron',
    ],
    [
      'a namespace call',
      "const a = jobs.defineTask('synthetic.a', {});",
      'defineTask',
    ],
    [
      'a renamed import',
      "import { defineTask as task } from '../jobs.ts';",
      'defineTask',
    ],
  ] as const) {
    test(`the check catches ${name}`, () => {
      expect(hiddenDefinitions(source)).toEqual([
        `${problem}() must be the value of an exported const`,
      ]);
    });
  }
});

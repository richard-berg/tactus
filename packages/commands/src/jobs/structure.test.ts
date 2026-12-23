// Every defined task has one handler, every handler a defined task, and every cron is well formed
// (#156).
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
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
  const entries = await readdir(SRC, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    const path = join(entry.parentPath, entry.name);
    if (!entry.isFile() || !path.endsWith('.ts')) continue;
    if (path.endsWith('.test.ts') || path.includes(join(SRC, 'testing'))) {
      continue;
    }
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

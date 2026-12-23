// Every product task handler and cron (#156). structure.test.ts checks that each `defineTask()` in
// src/ has one handler here.
import type { CronHandler, TaskHandler } from './define.ts';

export const taskHandlers: readonly TaskHandler[] = [];

export const cronHandlers: readonly CronHandler[] = [];

// Every product task handler and cron (#156). structure.test.ts checks that each `defineTask()` in
// src/ has one handler here.
import { refreshAllCron, refreshOrgHandler } from '../audience/refresh.ts';
import { deliverEmailHandler } from '../notify/delivery.ts';
import type { CronHandler, TaskHandler } from './define.ts';

export const taskHandlers: readonly TaskHandler[] = [
  refreshOrgHandler,
  deliverEmailHandler,
];

export const cronHandlers: readonly CronHandler[] = [refreshAllCron];

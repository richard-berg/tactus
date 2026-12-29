import { reminderFinder } from '../notify/reminder-finder.ts';
// Every product task handler and cron (#156). structure.test.ts checks that each `defineTask()` in
// src/ has one handler here.
import { refreshAllCron, refreshOrgHandler } from '../audience/refresh.ts';
import { deliverEmailHandler } from '../notify/delivery.ts';
import {
  notifyTick,
  createTick,
  reportScheduleFinder,
} from '../notify/tick.ts';
import type { CronHandler, TaskHandler } from './define.ts';

export const taskHandlers: readonly TaskHandler[] = [
  refreshOrgHandler,
  deliverEmailHandler,
  createTick([reportScheduleFinder, reminderFinder]).orgTick,
];

export const cronHandlers: readonly CronHandler[] = [
  refreshAllCron,
  notifyTick,
];

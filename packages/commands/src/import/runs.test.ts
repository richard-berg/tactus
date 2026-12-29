import { IMPORT_RUN_STATUSES, type ImportRunStatus } from '@tactus/domain';
import { expect, test } from 'vitest';
import { CommandMisuseError } from '../errors.ts';
import { assertImportTransition } from './runs.ts';

test('every transition outside the import lifecycle is command misuse', () => {
  const legal: Record<ImportRunStatus, ImportRunStatus[]> = {
    queued: ['fetching', 'cancelled'],
    fetching: ['mapping', 'cancelled', 'failed'],
    mapping: ['awaiting_review', 'cancelled', 'failed'],
    awaiting_review: ['committing', 'mapping', 'cancelled'],
    committing: ['committed', 'awaiting_review', 'failed'],
    failed: [],
    committed: [],
    cancelled: [],
  };
  for (const from of IMPORT_RUN_STATUSES)
    for (const to of IMPORT_RUN_STATUSES) {
      const attempt = () => {
        assertImportTransition(from, to);
      };
      if (legal[from].includes(to)) expect(attempt).not.toThrow();
      else expect(attempt).toThrow(CommandMisuseError);
    }
});

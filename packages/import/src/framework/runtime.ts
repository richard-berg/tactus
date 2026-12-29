import { timeContext } from '@tactus/clock';
import {
  CommandConflictError,
  CommandForbidden,
  CommandInputError,
  CommandNotFound,
  CommandRejected,
  TimeTravelActiveError,
  type CommandContext,
} from '@tactus/commands';
import { systemActor } from '@tactus/commands/system';
import { IMPORT_ERROR_CODES } from '@tactus/domain';
import { z } from 'zod';
import { ImportError } from './import-error.ts';
import type { ImportDeps } from './stage.ts';

const identifier = z.uuid().refine((value) => value === value.toLowerCase());
const errorCode = z.enum(IMPORT_ERROR_CODES);

type ImportPurpose = 'job.import.map' | 'job.import.commit' | 'import.commit';

export function conflict(): never {
  throw new ImportError('commit_conflict');
}

export function checkIdentifier(value: string): void {
  if (!identifier.safeParse(value).success) conflict();
}

export function importContext(
  deps: ImportDeps,
  orgId: string,
  requestId: string,
  purpose: ImportPurpose,
): CommandContext {
  if (deps.timeTravel !== null) throw new TimeTravelActiveError();

  checkIdentifier(orgId);
  checkIdentifier(requestId);

  return {
    orgId,
    requestId,
    ...timeContext(deps.clock, deps.timeTravel),
    actor: systemActor(purpose),
    source: 'import',
  };
}

/**
 * Reconstruct recognized failures without retaining input, diagnostics,
 * arbitrary command details, database errors, or nested causes.
 */
export function failImport(error: unknown): never {
  if (error instanceof ImportError) {
    const code = errorCode.safeParse(error.code);

    if (code.success) {
      throw new ImportError(code.data, {
        retryable: error.retryable,
      });
    }
  }

  if (error instanceof TimeTravelActiveError) {
    throw new TimeTravelActiveError();
  }

  if (error instanceof CommandForbidden) {
    throw new CommandForbidden();
  }

  if (error instanceof CommandNotFound) {
    throw new CommandNotFound();
  }

  if (error instanceof CommandRejected) {
    if (error.code === 'org_not_in_evaluation') {
      throw new CommandRejected('org_not_in_evaluation', {
        status: error.status === 422 ? 422 : 409,
      });
    }

    if (error.code === 'invalid_review_item') {
      throw new ImportError('unexpected_response');
    }

    conflict();
  }

  if (
    error instanceof CommandConflictError ||
    error instanceof CommandInputError
  ) {
    conflict();
  }

  throw new ImportError('internal');
}

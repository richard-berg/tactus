import { AppError, type AppErrorOptions } from '@tactus/observability';

type CommandMessage =
  | 'Commands are refused while time travel is on'
  | 'The command input is invalid'
  | 'The actor may not run this command'
  | 'The command target was not found'
  | 'The command was rejected'
  | 'The command conflicts with existing data'
  | 'The command wrote state without emitting a domain event'
  | 'The command layer was used incorrectly';

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

/** Base class, so callers can tell command errors from everything else. */
export abstract class CommandError extends AppError<CommandMessage> {
  abstract readonly code: string;
}

/** A command was run while a time-travel instant was set (invariant 16). */
export class TimeTravelActiveError extends CommandError {
  readonly code = 'time_travel_active';
  constructor() {
    super('Commands are refused while time travel is on');
  }
}

export interface InputIssue {
  readonly path: readonly (string | number)[];
  /** A Zod issue code, such as `invalid_type`. */
  readonly code: string;
}

/** The input failed the command's schema. Keeps Zod's paths and codes, never its messages. */
export class CommandInputError extends CommandError {
  readonly code = 'invalid_input';
  readonly issues: readonly InputIssue[];
  constructor(issues: readonly InputIssue[]) {
    super('The command input is invalid');
    this.issues = issues;
  }
}

/** `authorize` refused the command. */
export class CommandForbidden extends CommandError {
  readonly code = 'forbidden';
  constructor() {
    super('The actor may not run this command');
  }
}

/** The command's target doesn't exist, or the actor can't see it. */
export class CommandNotFound extends CommandError {
  readonly code = 'not_found';
  constructor() {
    super('The command target was not found');
  }
}

/** A domain rule refused the command. `code` is a snake_case domain code. */
export class CommandRejected extends CommandError {
  readonly code: string;
  readonly status: 409 | 422;
  /** Public problem data. Only `directory` data, such as IDs. */
  readonly problemDetails: Readonly<Record<string, JsonValue>> | undefined;
  constructor(
    code: string,
    options: AppErrorOptions & {
      status?: 409 | 422;
      problemDetails?: Readonly<Record<string, JsonValue>>;
    } = {},
  ) {
    super('The command was rejected', options);
    this.code = code;
    this.status = options.status ?? 409;
    this.problemDetails = options.problemDetails;
  }
}

/** A unique constraint refused the write. Names the constraint, never the value. */
export class CommandConflictError extends CommandError {
  readonly code = 'conflict';
  readonly constraint: string | undefined;
  constructor(constraint: string | undefined) {
    super('The command conflicts with existing data');
    this.constraint = constraint;
  }
}

/** An org-scoped command wrote state without emitting a domain event (a bug). */
export class CommandWithoutEventError extends CommandError {
  readonly code = 'command_without_event';
  constructor() {
    super('The command wrote state without emitting a domain event');
  }
}

export type MisuseReason =
  | 'scope_needs_org'
  | 'invalid_import_transition'
  | 'missing_import_registry'
  | 'scope_forbids_org'
  | 'emit_without_tenant'
  | 'invalid_event'
  | 'for_org_in_org_command'
  | 'nested_for_org'
  | 'invalid_job_payload'
  | 'invalid_enqueue_options'
  | 'wipe_requires_snapshot'
  | 'wipe_after_emit'
  | 'wipe_org_mismatch'
  | 'job_org_mismatch';

/** The command layer was used incorrectly (a bug). */
export class CommandMisuseError extends CommandError {
  readonly code = 'command_misuse';
  readonly reason: MisuseReason;
  constructor(reason: MisuseReason) {
    super('The command layer was used incorrectly');
    this.reason = reason;
  }
}

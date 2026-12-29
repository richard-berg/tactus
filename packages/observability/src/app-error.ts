// AppError (#104): an Error whose message is a string literal, with values in `details`, where
// redact() can see them by key. ADR-017, invariant 10.
import type { Message } from './logger.ts';

export interface AppErrorOptions {
  cause?: Error | undefined;
  /** Redacted by key, like logger fields: use the source field's name, such as `{ orgPersonId }`. */
  details?: Readonly<Record<string, unknown>>;
}

/**
 * The base for our own errors. `new AppError('import row rejected')` compiles; an interpolated
 * template or a `string` doesn't. A subclass declares its messages:
 * `class ImportRowError extends AppError<'import row rejected'> {}`.
 */
export class AppError<M extends string = never> extends Error {
  readonly details: Readonly<Record<string, unknown>>;

  constructor(message: Message<M>, options: AppErrorOptions = {}) {
    // TypeScript also accepts plain objects with name and message as Error.
    const cause: unknown = options.cause;
    super(
      message,
      'cause' in options && (cause instanceof Error || cause === undefined)
        ? { cause }
        : undefined,
    );
    Object.defineProperty(this, 'name', {
      value: new.target.name,
      writable: true,
      enumerable: false,
      configurable: true,
    });
    this.details = Object.freeze({ ...options.details });
  }
}

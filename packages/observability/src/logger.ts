import type { Clock } from '@tactus/clock';
import { pino, type Logger as PinoLogger } from 'pino';
import { redact, type RedactionPolicy } from './redact.ts';

export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';

/**
 * A string literal or a union of them. `string` and the pattern types TS infers for interpolated
 * templates (`note: ${string}`) become `never`, so values can't reach a message: put them in fields.
 * `{ [K in never]: never }` is `{}`, spelled so the empty-object lint rules accept it: only an
 * index signature (from `string` or a pattern) lets an empty object satisfy `Record<M, 1>`.
 */
export type Message<M extends string> =
  { [K in never]: never } extends Record<M, 1> ? never : M;

export interface LogFn {
  <M extends string>(msg: Message<M>): void;
  <M extends string>(fields: Record<string, unknown>, msg: Message<M>): void;
}

export type Logger = Record<LogLevel, LogFn> & {
  /** A logger that adds `bindings`, redacted, to every record. */
  child(bindings: Record<string, unknown>): Logger;
};

export interface LoggerOptions {
  clock: Clock;
  policy: RedactionPolicy;
  /** Records below this level are dropped. Defaults to `'info'`. */
  level?: LogLevel;
  /** Receives one JSON line per record. Defaults to `process.stdout`. */
  destination?: { write(line: string): void };
}

/**
 * A structured JSON logger (ADR-018). Each record is one line, `{ level, time, msg, ...bindings,
 * ...fields }`, with `time` from the injected clock. Fields and bindings pass through `redact()`.
 */
export function createLogger(opts: LoggerOptions): Logger {
  const { clock, policy } = opts;
  const base = pino(
    {
      level: opts.level ?? 'info',
      base: null,
      timestamp: () => `,"time":${JSON.stringify(clock.now().toString())}`,
      formatters: { level: (label) => ({ level: label }) },
      // Fields arrive already redacted; pino's own error serializer would copy them back out unfiltered.
      serializers: { err: (value: unknown) => value },
    },
    opts.destination ?? process.stdout,
  );
  return wrap(base, policy);
}

/** pino reads a string first argument as the message, so redacted fields must stay an object. */
function fields(
  value: unknown,
  policy: RedactionPolicy,
): Record<string, unknown> {
  const safe = redact(value, policy);
  return typeof safe === 'object' && safe !== null && !Array.isArray(safe)
    ? (safe as Record<string, unknown>)
    : { fields: safe };
}

function wrap(base: PinoLogger, policy: RedactionPolicy): Logger {
  const method =
    (level: LogLevel): LogFn =>
    (first: unknown, msg?: string): void => {
      if (!base.isLevelEnabled(level)) return;
      if (typeof first === 'string') base[level](first);
      else base[level](fields(first, policy), msg);
    };
  return {
    trace: method('trace'),
    debug: method('debug'),
    info: method('info'),
    warn: method('warn'),
    error: method('error'),
    fatal: method('fatal'),
    child: (bindings) => wrap(base.child(fields(bindings, policy)), policy),
  };
}

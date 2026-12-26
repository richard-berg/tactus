import type { Clock } from '@tactus/clock';
import { pino, type Logger as PinoLogger } from 'pino';
import { redact, type RedactionPolicy } from './redact.ts';

export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';

/**
 * A string literal or a union of them. `string` and the pattern types TS infers for interpolated
 * templates (`note: ${string}`) become `never`, so values can't reach a message: put them in fields.
 * Check each union member separately so a required literal key cannot hide a pattern.
 * `{ [K in never]: never }` is `{}`, spelled so the empty-object lint rules accept it: only an
 * index signature (from `string` or a pattern) lets an empty object satisfy `Record<M, 1>`.
 */
export type Message<M extends string> = M extends unknown
  ? { [K in never]: never } extends Record<M, 1>
    ? never
    : M
  : never;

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
  /** `'cloud-logging'` adds the fields Cloud Logging reads (ADR-014). Defaults to `'tactus'`. */
  format?: 'tactus' | 'cloud-logging';
  /** The active span, read for each record. Used only by `'cloud-logging'`. */
  traceContext?: () => TraceContext | undefined;
  /** The project that owns the traces. Required with `'cloud-logging'` and `traceContext`. */
  gcpProjectId?: string;
}

export interface TraceContext {
  traceId: string;
  spanId: string;
  sampled: boolean;
}

const SEVERITY: Record<LogLevel, string> = {
  trace: 'DEBUG',
  debug: 'DEBUG',
  info: 'INFO',
  warn: 'WARNING',
  error: 'ERROR',
  fatal: 'CRITICAL',
};

/** 32 and 16 hex digits, not all zeros (W3C Trace Context). */
const TRACE_ID = /^(?!0+$)[0-9a-f]{32}$/;
const SPAN_ID = /^(?!0+$)[0-9a-f]{16}$/;

/** What a format adds to a record, after redaction. */
type Extend = (level: LogLevel, msg: unknown) => Record<string, unknown>;

function cloudLogging(opts: LoggerOptions): Extend {
  const { traceContext, gcpProjectId } = opts;
  if (traceContext !== undefined && !gcpProjectId) {
    throw new Error('gcpProjectId is required with traceContext');
  }
  const trace = (): Record<string, unknown> => {
    let context: TraceContext | undefined;
    try {
      context = traceContext?.();
    } catch {
      return {};
    }
    if (
      context === undefined ||
      !TRACE_ID.test(context.traceId) ||
      !SPAN_ID.test(context.spanId)
    ) {
      return {};
    }
    return {
      'logging.googleapis.com/trace': `projects/${String(gcpProjectId)}/traces/${context.traceId}`,
      'logging.googleapis.com/spanId': context.spanId,
      'logging.googleapis.com/trace_sampled': context.sampled,
    };
  };
  return (level, msg) => ({
    severity: SEVERITY[level],
    ...(typeof msg === 'string' ? { message: msg } : {}),
    ...trace(),
  });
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
  const extend =
    opts.format === 'cloud-logging' ? cloudLogging(opts) : undefined;
  return wrap(base, policy, extend);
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

function wrap(
  base: PinoLogger,
  policy: RedactionPolicy,
  extend: Extend | undefined,
): Logger {
  const method =
    (level: LogLevel): LogFn =>
    (first: unknown, msg?: string): void => {
      if (!base.isLevelEnabled(level)) return;
      const text = typeof first === 'string' ? first : msg;
      const own = typeof first === 'string' ? undefined : fields(first, policy);
      if (extend !== undefined) {
        base[level]({ ...own, ...extend(level, text) }, text);
      } else if (own === undefined) base[level](text);
      else base[level](own, text);
    };
  return {
    trace: method('trace'),
    debug: method('debug'),
    info: method('info'),
    warn: method('warn'),
    error: method('error'),
    fatal: method('fatal'),
    child: (bindings) =>
      wrap(base.child(fields(bindings, policy)), policy, extend),
  };
}

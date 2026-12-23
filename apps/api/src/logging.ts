// The API's logger, as `main.ts` and `instrument.ts` build it (ADR-018).
import { trace, TraceFlags } from '@opentelemetry/api';
import {
  createLogger,
  type Logger,
  type LoggerOptions,
  type TraceContext,
} from '@tactus/observability';

/** The active span's IDs. Sentry's OpenTelemetry setup starts the spans; without it, there's none. */
function traceContext(): TraceContext | undefined {
  const span = trace.getActiveSpan()?.spanContext();
  return (
    span && {
      traceId: span.traceId,
      spanId: span.spanId,
      sampled: (span.traceFlags & TraceFlags.SAMPLED) !== 0,
    }
  );
}

/** Writes Cloud Logging's fields when `GOOGLE_CLOUD_PROJECT` is set (ADR-014). */
export function createAppLogger(
  env: Readonly<Record<string, string | undefined>>,
  options: Pick<LoggerOptions, 'clock' | 'policy' | 'destination'>,
): Logger {
  const gcpProjectId = env['GOOGLE_CLOUD_PROJECT'];
  return createLogger({
    ...options,
    ...(gcpProjectId
      ? { format: 'cloud-logging', gcpProjectId, traceContext }
      : {}),
  });
}

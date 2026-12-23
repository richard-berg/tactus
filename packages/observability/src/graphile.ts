// graphile-worker's log sink (#156, ADR-018). Its messages and metadata can quote error messages and
// job payloads, so only the level and the scope's label are kept. It takes no graphile-worker
// dependency: @tactus/commands passes this factory to graphile-worker's `Logger`.
import type { Logger, LogLevel } from './logger.ts';

export type GraphileLevel = 'error' | 'warning' | 'info' | 'debug';

const LEVELS: Record<GraphileLevel, LogLevel> = {
  error: 'error',
  warning: 'warn',
  info: 'info',
  debug: 'debug',
};

export function graphileLogFactory(log: Logger) {
  return (scope: { label?: string }) =>
    (level: GraphileLevel): void => {
      const { label } = scope;
      log[LEVELS[level]](
        label === undefined ? {} : { scope: label },
        'graphile-worker',
      );
    };
}

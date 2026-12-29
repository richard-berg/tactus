import type { ConnectorKind } from '@tactus/domain';
import type { z } from 'zod';
import type { HandlerContext } from '../context.ts';
import type { TaskDefinition } from '../jobs.ts';
import { CommandMisuseError, CommandRejected } from '../errors.ts';

type RunTask<Name extends string> = TaskDefinition<Name, { runId: z.ZodUUID }>;

/** Composition-time dependencies only. Never supplied by the command input or a job payload. */
export interface ImportRegistry {
  tasks: {
    check: TaskDefinition<'import.check_source', { sourceId: z.ZodUUID }>;
    fetch: RunTask<'import.fetch'>;
    map: TaskDefinition<
      'import.map',
      { runId: z.ZodUUID; mappingId: z.ZodOptional<z.ZodUUID> }
    >;
    commit: RunTask<'import.commit'>;
    cleanup: RunTask<'import.cleanup'>;
  };
  connectorEnabled(orgId: string, kind: ConnectorKind): boolean;
  configurations: ReadonlyMap<ConnectorKind, z.ZodType>;
  valueSets?: ReadonlyMap<string, z.ZodType>;
  decisions: ReadonlyMap<
    string,
    z.ZodType | ((defaultValue: unknown, proposal: unknown) => z.ZodType)
  >;
}

export function imports(ctx: HandlerContext): ImportRegistry {
  if (!ctx.imports) throw new CommandMisuseError('missing_import_registry');
  return ctx.imports;
}

export function enabledConfig(
  ctx: HandlerContext,
  orgId: string,
  kind: ConnectorKind,
) {
  const registry = imports(ctx);
  const config = registry.configurations.get(kind);
  if (!config || !registry.connectorEnabled(orgId, kind))
    throw new CommandRejected('connector_disabled');
  return config;
}

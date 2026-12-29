import { defineTask, type ImportRegistry } from '@tactus/commands';
import type { ConnectorKind } from '@tactus/domain';
import { z } from 'zod';
import { choirGeniusConnector } from '../connectors/choirgenius/index.ts';
import {
  orderStages,
  validateConnectors,
  type Connector,
  type MapStage,
  type RecordSchemas,
} from '../framework/index.ts';

export const check = defineTask('import.check_source', { sourceId: z.uuid() });
export const fetchTask = defineTask('import.fetch', { runId: z.uuid() });
export const map = defineTask('import.map', {
  runId: z.uuid(),
  mappingId: z.uuid().optional(),
});
export const commit = defineTask('import.commit', { runId: z.uuid() });
export const cleanup = defineTask('import.cleanup', { runId: z.uuid() });

export function importFlagsFromEnv(env: NodeJS.ProcessEnv) {
  const allowed = new Set(
    z.array(z.uuid().toLowerCase()).parse(
      env.TACTUS_MONDAY_IMPORT_ORGS?.trim()
        .split(/[\s,]+/)
        .filter(Boolean) ?? [],
    ),
  );
  return {
    connectorEnabled(orgId: string, kind: ConnectorKind) {
      return kind === 'choirgenius' || allowed.has(orgId.toLowerCase());
    },
  };
}

export type RegisteredConnector = Connector<unknown, unknown, RecordSchemas>;
export interface ImportRegistration {
  connectors?: readonly RegisteredConnector[];
  stages: readonly MapStage[];
  flags: Pick<ImportRegistry, 'connectorEnabled'>;
}

export function createImportRegistry({
  connectors = [choirGeniusConnector],
  stages,
  flags,
}: ImportRegistration): ImportRegistry {
  validateConnectors(connectors);
  const kinds = orderStages(stages).flatMap((stage) => stage.kinds);
  return {
    tasks: { check, fetch: fetchTask, map, commit, cleanup },
    connectorEnabled: (orgId, kind) => flags.connectorEnabled(orgId, kind),
    configurations: new Map(connectors.map((c) => [c.kind, c.configSchema])),
    decisions: new Map(kinds.map((k) => [k.kind, k.valueFor ?? k.value])),
    valueSets: new Map(
      kinds.flatMap((k) => (k.valueSet ? [[k.kind, k.valueSet] as const] : [])),
    ),
  };
}

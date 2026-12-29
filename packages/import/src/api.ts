// API and worker share task definitions and schemas, never worker capabilities.
// Keep the request entry point independent of connector code and system actors.
import { defineTask, type ImportRegistry } from '@tactus/commands';
import {
  CONNECTOR_KINDS,
  ImportConfigSchemas,
  type ConnectorKind,
} from '@tactus/domain';
import { z } from 'zod';
import type { MapStage } from './framework/stage.ts';
import { kinds as identityKinds } from './identity/model.ts';
import { attendanceKinds, rosterKinds } from './mapping/attendance-reviews.ts';
import { auditionReviews } from './mapping/audition-reviews.ts';
import { scheduleKinds } from './mapping/schedule-reviews.ts';
import {
  peopleKinds,
  structureKinds,
  taxonomyKinds,
} from './mapping/reviews.ts';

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

export interface ImportApiRegistration {
  connectors?: readonly { kind: ConnectorKind; configSchema: z.ZodType }[];
  stages: readonly Pick<MapStage, 'kinds'>[];
  flags: Pick<ImportRegistry, 'connectorEnabled'>;
}

const defaultConnectors = CONNECTOR_KINDS.map((kind) => ({
  kind,
  configSchema: ImportConfigSchemas[kind],
}));

export function defaultImportRegistration(
  flags = importFlagsFromEnv({}),
): ImportApiRegistration {
  return {
    connectors: defaultConnectors,
    stages: [
      { kinds: identityKinds },
      { kinds: peopleKinds },
      { kinds: structureKinds },
      { kinds: taxonomyKinds },
      { kinds: scheduleKinds },
      { kinds: auditionReviews },
      { kinds: rosterKinds },
      { kinds: attendanceKinds },
    ],
    flags,
  };
}

export function importSchemaRegistry({
  connectors = defaultConnectors,
  stages,
  flags,
}: ImportApiRegistration): ImportRegistry {
  const kinds = stages.flatMap((stage) => stage.kinds);
  return {
    tasks: { check, fetch: fetchTask, map, commit, cleanup },
    connectorEnabled: (orgId, kind) => flags.connectorEnabled(orgId, kind),
    configurations: new Map(connectors.map((c) => [c.kind, c.configSchema])),
    decisions: new Map(
      kinds
        .filter((k) => !k.readOnly)
        .map((k) => [k.kind, k.valueFor ?? k.value]),
    ),
    valueSets: new Map(
      kinds.flatMap((k) => (k.valueSet ? [[k.kind, k.valueSet] as const] : [])),
    ),
  };
}

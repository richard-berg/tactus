import type { ImportRegistry } from '@tactus/commands';
import { importSchemaRegistry } from '../api.ts';
export { importFlagsFromEnv } from '../api.ts';
import { choirGeniusConnector } from '../connectors/choirgenius/index.ts';
import {
  orderStages,
  validateConnectors,
  type Connector,
  type MapStage,
  type RecordSchemas,
} from '../framework/index.ts';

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
  return importSchemaRegistry({
    connectors,
    stages: orderStages(stages),
    flags,
  });
}

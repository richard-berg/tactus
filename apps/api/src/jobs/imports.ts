// Worker-only composition. The API shares only schemas, task definitions and flags.
import { choirGeniusConnector, importMapping } from '@tactus/import';
import {
  createImportWorker,
  type ImportWorkerOptions,
} from '@tactus/import/jobs';
import { mondayConnector } from '@tactus/import-monday';

type Mapping = Pick<ImportWorkerOptions, 'stages' | 'writers'>;
type WorkerDeps = Omit<
  ImportWorkerOptions,
  'connectors' | 'flags' | keyof Mapping
>;

export function createWorkerImports(
  options: WorkerDeps & (Mapping | { stages?: never; writers?: never }),
  flags: ImportWorkerOptions['flags'],
) {
  return createImportWorker({
    ...options,
    stages: options.stages ?? importMapping.stages,
    writers: options.writers ?? importMapping.writers,
    connectors: [choirGeniusConnector, mondayConnector],
    flags,
  });
}

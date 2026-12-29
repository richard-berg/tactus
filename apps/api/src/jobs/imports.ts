// Worker-only composition. The runner supplies the import infrastructure,
// stages and writers. The API needs only the domain configuration schemas.
import { choirGeniusConnector } from '@tactus/import';
import {
  createImportWorker,
  type ImportWorkerOptions,
} from '@tactus/import/jobs';
import { mondayConnector } from '@tactus/import-monday';

export function createWorkerImports(
  options: Omit<ImportWorkerOptions, 'connectors' | 'flags'>,
  flags: ImportWorkerOptions['flags'],
) {
  return createImportWorker({
    ...options,
    connectors: [choirGeniusConnector, mondayConnector],
    flags,
  });
}

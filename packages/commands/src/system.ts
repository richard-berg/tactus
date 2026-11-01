// `@tactus/commands/system`: the only way to build a `system` actor (#114, C5). In apps/api, only the
// worker entrypoint (apps/api/src/worker.ts, #156) may import this subpath; a structure test there
// enforces it, so no request can act as the system.
import {
  isSystemPurpose,
  type SystemActor,
  type SystemPurpose,
} from '@tactus/db';

export type { SystemActor, SystemPurpose } from '@tactus/db';

/**
 * A `system` actor for `purpose`, such as `seed.synthetic`, `import.commit`, or `job.<task name>`.
 * It may run only commands that list `purpose` in their `system` list, and those skip `authorize`.
 * Throws a `TypeError` unless `purpose` is dot-separated lower snake case, at most 64 characters.
 */
export function systemActor(purpose: SystemPurpose): SystemActor {
  if (!isSystemPurpose(purpose)) {
    throw new TypeError(
      'system purpose must be dot-separated lower snake case, at most 64 characters',
    );
  }
  return { kind: 'system', purpose };
}

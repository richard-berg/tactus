import { reportPermissions } from '@tactus/commands';
import { createReportKindRegistry } from '@tactus/notify';

// Both entrypoints register the same code-owned kinds. #63–65 supply the first ones.
export function productReports() {
  return createReportKindRegistry([], reportPermissions);
}

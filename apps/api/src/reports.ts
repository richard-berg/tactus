import { reportPermissions } from '@tactus/commands';
import {
  createReportKindRegistry,
  preRehearsalReportKind,
  pipelineReportKind,
} from '@tactus/notify';

// Both entrypoints register the same code-owned kinds.
export function productReports() {
  return createReportKindRegistry(
    [preRehearsalReportKind, pipelineReportKind],
    reportPermissions,
  );
}

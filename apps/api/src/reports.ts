import { reportPermissions } from '@tactus/commands';
import {
  createReportKindRegistry,
  preRehearsalReportKind,
} from '@tactus/notify';

// Both entrypoints register the same code-owned kinds.
export function productReports() {
  return createReportKindRegistry([preRehearsalReportKind], reportPermissions);
}

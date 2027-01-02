// Attendance policy events (#62). No names or guidance: the audit log keeps the ladder's history.
import { z } from 'zod';
import { defineEvent } from './define.ts';

export const attendancePolicyConfigured = defineEvent(
  'attendance_policy.configured',
  {
    ladderId: z.uuid(),
    ensembleId: z.uuid(),
    stepCount: z.int(),
    versionId: z.uuid().optional(),
    effectiveAt: z.iso.datetime().optional(),
    adoptedProductionIds: z.array(z.uuid()).optional(),
  },
);

export const attendancePolicyEvents = [attendancePolicyConfigured] as const;

// Shared with the browser without loading the server's object schemas (strict CSP).
export const CG_BASE_URL =
  /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.choirgenius\.com\/?$/;

export const IMPORT_RUN_STATUSES = [
  'queued',
  'fetching',
  'mapping',
  'awaiting_review',
  'committing',
  'committed',
  'failed',
  'cancelled',
] as const;
export type ImportRunStatus = (typeof IMPORT_RUN_STATUSES)[number];

export const ACTIVE_RUN_STATUSES = [
  'queued',
  'fetching',
  'mapping',
  'awaiting_review',
  'committing',
] as const satisfies readonly ImportRunStatus[];
export type ActiveRunStatus = (typeof ACTIVE_RUN_STATUSES)[number];

const transitions: Record<ImportRunStatus, readonly ImportRunStatus[]> = {
  queued: ['fetching', 'cancelled'],
  fetching: ['mapping', 'cancelled', 'failed'],
  mapping: ['awaiting_review', 'cancelled', 'failed'],
  awaiting_review: ['mapping', 'committing', 'cancelled'],
  committing: ['committed', 'awaiting_review', 'failed'],
  committed: [],
  failed: [],
  cancelled: [],
};

export function canTransitionImportRun(
  from: ImportRunStatus,
  to: ImportRunStatus,
): boolean {
  return transitions[from].includes(to);
}

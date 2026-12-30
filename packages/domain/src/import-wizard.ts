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

// Partition members are ordered by their encoded external keys. The nested
// default groups can interleave, so flattening alone would pair the wrong
// people with their keys when an administrator regroups them.
export function encodeImportKey(parts: readonly string[]) {
  if (!parts.length || parts.some((part) => typeof part !== 'string'))
    throw new Error('Invalid import key');
  return parts.map((part) => encodeURIComponent(part)).join('/');
}
export function importIdentityKey(key: {
  sourceId: string;
  type: string;
  id: string;
}) {
  return encodeImportKey([key.sourceId.toLowerCase(), key.type, key.id]);
}

// Use the same section palette for the mapping and its editable preview.
export const importSectionParents = ['Soprano', 'Alto', 'Tenor', 'Bass'];
const palette = [
  '#b03a5b',
  '#8e5bb5',
  '#2f7ea8',
  '#3d8b5f',
  '#b35d18',
  '#6d659f',
  '#287375',
  '#876334',
];
export function importParentColor(parent: string, index: number) {
  const canonical = importSectionParents.indexOf(parent);
  const color = palette[canonical >= 0 ? canonical : index % palette.length];
  if (!color) throw new Error('Invalid section order');
  return color;
}

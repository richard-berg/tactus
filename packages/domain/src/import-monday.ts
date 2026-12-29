import { z } from 'zod';
import { IsoDate } from './structure.ts';

const sourceId = z.string().regex(/^\d{1,20}$/);
const text = z.string().min(1);

// A small subset for board titles. Compile in Unicode mode so malformed escapes
// and braces cannot change how the safety check tokenizes the expression.
// No repeated groups (including nested quantifiers), assertions or backrefs.
// Bound independent choices as well, e.g. a*a*a*a* can backtrack without nesting.
function safePattern(source: string): boolean {
  if (source.length > 200) return false;
  try {
    new RegExp(source, 'u');
  } catch {
    return false;
  }
  const tokens = source
    .replace(/\[(?:\\.|[^\]\\])*\]|\\[^1-9k]/gu, 'x')
    .replaceAll('(?:', '(');
  if (/\\|\(\?|\)[?+*{]/u.test(tokens)) return false;
  const variable = tokens.match(/[?+*]|\{\d+,/gu)?.length ?? 0;
  return variable <= 2 && (tokens.match(/\|/gu)?.length ?? 0) <= 4;
}

const pattern = text
  .max(200)
  .refine(safePattern, { error: 'Invalid board pattern' });
const title = z.string().trim().min(1);

export const MondayConfig = z.strictObject({
  workspaceId: sourceId,
  rosterBoardPattern: pattern.default('^Roster (\\d{4})-(\\d{2})$'),
  auditionsBoardPattern: pattern.default('^Auditions$'),
  columns: z
    .strictObject({
      email: title,
      voicePart: title,
      chorusEmails: title,
      socialEmails: title,
      sectionLeader: title,
      sectionCoordinator: title,
      bio: title,
      website: title,
      heardAbout: title,
      inquiryDate: title,
      auditionDate: title,
      result: title,
      notes: title,
    })
    .partial()
    .default({}),
});
export type MondayConfig = z.infer<typeof MondayConfig>;

export const MondayCredentials = z.strictObject({
  token: z.string().min(1).max(4096).regex(/^\S+$/),
});
export type MondayCredentials = z.infer<typeof MondayCredentials>;

const status = z.strictObject({ index: z.int().nonnegative(), label: text });

export const MondayBoard = z.strictObject({
  boardId: sourceId,
  name: text,
  state: z.enum(['active', 'archived', 'deleted']),
  role: z.enum(['roster', 'auditions', 'other']),
  seasonLabel: text.optional(),
  groups: z.array(
    z.strictObject({ groupId: text, title: z.string(), position: text }),
  ),
  statusColumns: z.array(
    z.strictObject({
      columnId: text,
      title: z.string(),
      labels: z.array(
        status.extend({
          position: z.int().nullable(),
          color: text.nullable(),
        }),
      ),
    }),
  ),
  cycles: z.array(
    z.strictObject({
      columnId: text,
      title: text,
      startsOn: IsoDate.optional(),
      endsOn: IsoDate,
    }),
  ),
});
export type MondayBoard = z.infer<typeof MondayBoard>;

const item = {
  boardId: sourceId,
  itemId: sourceId,
  name: text,
  groupId: text,
  email: text.optional(),
  voicePart: status.optional(),
};

export const MondayRosterItem = z.strictObject({
  ...item,
  cycleStatuses: z.array(
    z.strictObject({ columnId: text, label: text.nullable() }),
  ),
  flags: z.strictObject({
    chorusEmails: z.boolean(),
    socialEmails: z.boolean(),
    sectionLeader: z.boolean(),
    sectionCoordinator: z.boolean(),
  }),
});
export type MondayRosterItem = z.infer<typeof MondayRosterItem>;

export const MondayAuditionItem = z.strictObject({
  ...item,
  groupTitle: z.string(),
  bio: text.optional(),
  website: text.optional(),
  heardAbout: text.optional(),
  inquiryDate: IsoDate.optional(),
  auditionDate: IsoDate.optional(),
  auditionTime: z.iso.time().optional(),
  result: status.optional(),
  auditionNotes: text.optional(),
});
export type MondayAuditionItem = z.infer<typeof MondayAuditionItem>;

export const MondayRecords = {
  'monday.board': MondayBoard,
  'monday.roster_item': MondayRosterItem,
  'monday.audition_item': MondayAuditionItem,
};
export type MondayRecordKind = keyof typeof MondayRecords;

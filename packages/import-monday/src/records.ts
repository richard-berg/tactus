import { Temporal } from '@tactus/clock';
import {
  type MondayBoard,
  type MondayAuditionItem,
  type MondayConfig,
  type MondayRosterItem,
} from '@tactus/domain';
import { ImportError } from '@tactus/import';
import { z } from 'zod';
import type { Board, Item, Value } from './protocol.ts';

const titles = {
  email: 'Email',
  voicePart: 'Voice Part',
  chorusEmails: 'Chorus Emails',
  socialEmails: 'Social Emails',
  sectionLeader: 'Section Leader',
  sectionCoordinator: 'Section Coordinator',
  bio: 'Bio',
  website: 'Website',
  heardAbout: 'How they heard about us',
  inquiryDate: 'Inquiry Date',
  auditionDate: 'Audition Date',
  result: 'Result',
  notes: 'Notes',
} satisfies Required<MondayConfig['columns']>;

const months = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
];
const concert =
  /\b([a-z]{3})\s+(\d{1,2})(?:-(?:([a-z]{3})\s+)?(\d{1,2}))?,\s*(\d{4})$/iu;

export function cycleDates(title: string) {
  const match = concert.exec(title.trim().toLowerCase());
  if (!match) return;
  const [, firstMonth, firstDay, lastMonth, lastDay, year] = match;
  function date(month: string | undefined, day: string | undefined) {
    return Temporal.PlainDate.from(
      {
        year: Number(year),
        month: months.indexOf(month ?? '') + 1,
        day: Number(day),
      },
      { overflow: 'reject' },
    ).toString();
  }
  try {
    const first = date(firstMonth, firstDay);
    if (!lastDay) return { endsOn: first };
    const last = date(lastMonth ?? firstMonth, lastDay);
    if (first <= last) return { startsOn: first, endsOn: last };
  } catch {
    // An impossible date is still an ordinary status column.
    return;
  }
}

const index = z
  .string()
  .regex(/^(0|[1-9]\d*)$/u)
  .refine((s) => Number.isSafeInteger(Number(s)));
const settings = z.object({
  labels: z.record(index, z.string()).optional(),
  labels_positions_v2: z.record(index, z.int()).optional(),
  labels_colors: z
    .record(index, z.object({ color: z.string().min(1) }))
    .optional(),
});

function labelsFor(raw: string) {
  try {
    const parsed = settings.parse(JSON.parse(raw));
    return Object.entries(parsed.labels ?? {}).flatMap(([key, label]) =>
      label.trim()
        ? [
            {
              index: Number(key),
              label,
              position: parsed.labels_positions_v2?.[key] ?? null,
              color: parsed.labels_colors?.[key]?.color ?? null,
            },
          ]
        : [],
    );
  } catch {
    throw new ImportError('unexpected_response');
  }
}

const normalize = (title: string) => title.trim().toLowerCase();
const defaultNotesTitle = normalize(titles.notes);

function status(v: Value | undefined) {
  if (v?.type !== 'status' || !v.label?.trim()) return;
  if (v.index == null) throw new ImportError('unexpected_response');
  return { index: v.index, label: v.label };
}

function text(v: Value | undefined) {
  if (!v) return;
  const content =
    v.type === 'status'
      ? v.label
      : v.type === 'email'
        ? v.email
        : v.type === 'date'
          ? v.date
          : v.text;
  return content?.trim() ? content : undefined;
}

function flag(v: Value | undefined) {
  return v?.type === 'checkbox'
    ? v.checked === true
    : text(v)?.trim().toLowerCase() === 'yes';
}

/** Keep the ID lookup and any newly observed status labels local to one board. */
export function readBoard(raw: Board, config: MondayConfig) {
  const roster = new RegExp(config.rosterBoardPattern, 'u').exec(raw.name);
  const auditions = new RegExp(config.auditionsBoardPattern, 'u').test(
    raw.name,
  );
  // A roster may expose directory fields. Never guess when the same
  // board could contain sensitive audition notes.
  if (roster && auditions) throw new ImportError('unexpected_response');
  const seasonLabel = roster?.slice(1).filter(Boolean).join('-');
  const board: MondayBoard = {
    boardId: raw.id,
    name: raw.name,
    state: raw.state,
    role: roster ? 'roster' : auditions ? 'auditions' : 'other',
    ...(seasonLabel ? { seasonLabel } : {}),
    groups: raw.groups.map(({ id, title, position }) => ({
      groupId: id,
      title,
      position,
    })),
    statusColumns: [],
    cycles: [],
  };
  const notesTitle = normalize(config.columns.notes ?? titles.notes);
  const reservedTitles = new Set<string>();
  let notesColumn: string | undefined;
  const columns = new Map<string, string>();
  const ids = new Set<string>();
  for (const column of raw.columns) {
    const { id: columnId, title } = column;
    if (ids.has(columnId)) throw new ImportError('unexpected_response');
    ids.add(columnId);
    const normalized = normalize(title);
    // Every board contributes directory metadata. Older boards can still
    // use the default notes title after a rename. Reserve both titles
    // before indexing ordinary fields, status labels or concert cycles.
    if (normalized === notesTitle || normalized === defaultNotesTitle) {
      reservedTitles.add(normalized);
      if (auditions && normalized === notesTitle) {
        if (notesColumn !== undefined)
          throw new ImportError('unexpected_response');
        notesColumn = columnId;
      }
      continue;
    }
    columns.set(normalized, columnId);
    if (column.type !== 'status') continue;
    board.statusColumns.push({
      columnId,
      title,
      labels: labelsFor(column.settings_str),
    });
    const dates = cycleDates(title);
    if (dates) board.cycles.push({ columnId, title, ...dates });
  }
  const statuses = new Map(
    board.statusColumns.map((c) => [c.columnId, c.labels]),
  );
  const groups = new Map(raw.groups.map((g) => [g.id, g.title]));
  function readItem(item: Item) {
    const values = new Map<string, Value>();
    for (const value of item.column_values) {
      if (values.has(value.id)) throw new ImportError('unexpected_response');
      values.set(value.id, value);
      const labels = statuses.get(value.id);
      if (!labels) continue;
      const observed = status(value);
      if (observed && !labels.some((s) => s.index === observed.index)) {
        labels.push({ ...observed, position: null, color: null });
      }
    }
    function field(name: Exclude<keyof typeof titles, 'notes'>) {
      const title = normalize(config.columns[name] ?? titles[name]);
      if (reservedTitles.has(title))
        throw new ImportError('unexpected_response');
      const columnId = columns.get(title);
      return columnId ? values.get(columnId) : undefined;
    }
    const email = text(field('email'));
    const voicePart = status(field('voicePart'));
    const common = {
      boardId: raw.id,
      itemId: item.id,
      groupId: item.group.id,
      name: item.name,
      ...(email ? { email } : {}),
      ...(voicePart ? { voicePart } : {}),
    };
    if (board.role === 'roster') {
      const record: MondayRosterItem = {
        ...common,
        cycleStatuses: board.cycles.map(({ columnId }) => ({
          columnId,
          label: text(values.get(columnId)) ?? null,
        })),
        flags: {
          chorusEmails: flag(field('chorusEmails')),
          socialEmails: flag(field('socialEmails')),
          sectionLeader: flag(field('sectionLeader')),
          sectionCoordinator: flag(field('sectionCoordinator')),
        },
      };
      return { kind: 'monday.roster_item' as const, record };
    }
    const groupTitle = groups.get(item.group.id);
    if (groupTitle === undefined) throw new ImportError('unexpected_response');
    const record: MondayAuditionItem = { ...common, groupTitle };
    const personal = {
      bio: text(field('bio')),
      website: text(field('website')),
      heardAbout: text(field('heardAbout')),
      inquiryDate: text(field('inquiryDate')),
      auditionDate: text(field('auditionDate')),
      auditionTime: field('auditionDate')?.time,
      result: status(field('result')),
      auditionNotes: notesColumn ? text(values.get(notesColumn)) : undefined,
    };
    // Omit blanks. SnapshotWriter rejects lossy JSON including undefined.
    for (const [key, value] of Object.entries(personal)) {
      if (value) Object.assign(record, { [key]: value });
    }
    return { kind: 'monday.audition_item' as const, record };
  }
  return { board, readItem };
}

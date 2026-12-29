import { z } from 'zod';
import { IsoDate } from './structure.ts';
import type { ImportSourceConfig } from './import.ts';
import { CG_BASE_URL } from './import-wizard.ts';
export { CG_BASE_URL };

export const ChoirGeniusConfig = z.strictObject({
  baseUrl: z
    .string()
    .regex(CG_BASE_URL, { error: 'Invalid ChoirGenius origin' }),
  historyFrom: IsoDate,
});
export type ChoirGeniusConfig = z.infer<typeof ChoirGeniusConfig>;

// Both the API preflight and the locked command must agree on the site,
// including the optional trailing slash and changes to the history window.
export function sameChoirGeniusSite(
  previous: ImportSourceConfig,
  next: ImportSourceConfig,
) {
  const from = previous.baseUrl;
  const to = next.baseUrl;
  if (from === to) return true;
  return (
    typeof from === 'string' &&
    typeof to === 'string' &&
    URL.canParse(from) &&
    URL.canParse(to) &&
    new URL(from).origin === new URL(to).origin
  );
}

export const ChoirGeniusCredentials = z.strictObject({
  username: z.string().min(1).max(254),
  password: z.string().min(1).max(1024),
});
export type ChoirGeniusCredentials = z.infer<typeof ChoirGeniusCredentials>;

const trimmed = z.string().trim().min(1, { error: 'Expected nonempty text' });
const text = trimmed.normalize('NFC');

const sourceId = z
  .string()
  .regex(/^[0-9]+$/, { error: 'Invalid ChoirGenius ID' })
  .max(512);

export const ChoirGeniusAddress = z.strictObject({
  lines: z.array(text),
  locality: text.optional(),
  region: text.optional(),
  postalCode: text.optional(),
  country: text.optional(),
});
export type ChoirGeniusAddress = z.infer<typeof ChoirGeniusAddress>;

export const ChoirGeniusAccount = z.strictObject({
  accountId: sourceId,
  displayName: text,
  givenName: text.optional(),
  familyName: text.optional(),
  nickname: text.optional(),
  pronouns: text.optional(),
  // Even NFC can turn a Kelvin sign into ASCII K before profile validation.
  emails: z.array(trimmed),
  phones: z.array(text),
  address: ChoirGeniusAddress.optional(),
  birthday: IsoDate.optional(),
  voicePart: text.optional(),
  roles: z.array(text),
  labels: z.array(text),
  subgroups: z.array(text),
  status: text.optional(),
});
export type ChoirGeniusAccount = z.infer<typeof ChoirGeniusAccount>;

export const ChoirGeniusCatalogRecord = z.strictObject({
  externalId: sourceId,
  name: text,
  accountCount: z.int().nonnegative(),
});
export type ChoirGeniusCatalogRecord = z.infer<typeof ChoirGeniusCatalogRecord>;

export const ChoirGeniusEventType = z.strictObject({
  typeId: sourceId,
  name: text,
});
export type ChoirGeniusEventType = z.infer<typeof ChoirGeniusEventType>;

const wallTime = z.iso
  .datetime({ local: true })
  .refine((value) => !value.endsWith('Z'));
export const ChoirGeniusEvent = z.strictObject({
  eventKey: sourceId,
  eventId: sourceId.optional(),
  typeId: sourceId,
  title: text,
  date: IsoDate,
  startsAt: wallTime.optional(),
  endsAt: wallTime.optional(),
  allDay: z.boolean().optional(),
  cancelled: z.boolean().optional(),
  derived: z.boolean(),
});
export type ChoirGeniusEvent = z.infer<typeof ChoirGeniusEvent>;

const rowIdentity = {
  rowKey: z.string().regex(/^[0-9a-f]{64}$/u),
  accountId: sourceId.optional(),
};
export const ChoirGeniusGridRow = z.strictObject({
  ...rowIdentity,
  rowName: text,
  resolution: z.enum(['resolved', 'no_account', 'ambiguous']),
});
export type ChoirGeniusGridRow = z.infer<typeof ChoirGeniusGridRow>;

const cell = { ...rowIdentity, eventKey: sourceId };
const attendance = ['1', '0.5', '0'] as const;
export const ChoirGeniusAttendance = z.strictObject({
  ...cell,
  value: z.enum(attendance),
});
export const ChoirGeniusForecast = z.strictObject({
  ...cell,
  value: z.enum([...attendance, 'v', 'LR', 'LA', 'LD', 'I', 'A', 'AA', 'AD']),
});

export const ChoirGeniusRecords = {
  'choirgenius.account': ChoirGeniusAccount,
  'choirgenius.label': ChoirGeniusCatalogRecord,
  'choirgenius.subgroup': ChoirGeniusCatalogRecord,
  'choirgenius.role': ChoirGeniusCatalogRecord,
  'choirgenius.voice_part': ChoirGeniusCatalogRecord,
  'choirgenius.event_type': ChoirGeniusEventType,
  'choirgenius.event': ChoirGeniusEvent,
  'choirgenius.grid_row': ChoirGeniusGridRow,
  'choirgenius.attendance': ChoirGeniusAttendance,
  'choirgenius.forecast': ChoirGeniusForecast,
};

export type ChoirGeniusRecordKind = keyof typeof ChoirGeniusRecords;

import { z } from 'zod';
import { IsoDate } from './structure.ts';

export const CG_BASE_URL =
  /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.choirgenius\.com\/?$/;

export const ChoirGeniusConfig = z.strictObject({
  baseUrl: z
    .string()
    .regex(CG_BASE_URL, { error: 'Invalid ChoirGenius origin' }),
  historyFrom: IsoDate,
});
export type ChoirGeniusConfig = z.infer<typeof ChoirGeniusConfig>;

export const ChoirGeniusCredentials = z.strictObject({
  username: z.string().min(1).max(254),
  password: z.string().min(1).max(1024),
});
export type ChoirGeniusCredentials = z.infer<typeof ChoirGeniusCredentials>;

const text = z
  .string()
  .trim()
  .normalize('NFC')
  .min(1, { error: 'Expected nonempty text' });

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
  emails: z.array(text),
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

export const ChoirGeniusRecords = {
  'choirgenius.account': ChoirGeniusAccount,
  'choirgenius.label': ChoirGeniusCatalogRecord,
  'choirgenius.subgroup': ChoirGeniusCatalogRecord,
  'choirgenius.role': ChoirGeniusCatalogRecord,
  'choirgenius.voice_part': ChoirGeniusCatalogRecord,
};

export type ChoirGeniusRecordKind = keyof typeof ChoirGeniusRecords;

import type { CapturedMailOrigin, CapturedMailReason } from '@tactus/domain';
import { isNotNull, sql } from 'drizzle-orm';
import { check, jsonb, text, uuid } from 'drizzle-orm/pg-core';
import { dataClass, tenantTable, tenantUniqueIndex } from '../conventions.ts';
import { instant } from '../temporal.ts';

export const mailAllowlistEntry = tenantTable(
  'mail_allowlist_entry',
  {
    address: dataClass('personal', text('address').notNull()),
    note: dataClass('personal', text('note')),
    createdAt: dataClass('directory', instant('created_at').notNull()),
  },
  (t) => [
    tenantUniqueIndex(t, 'mail_allowlist_entry_address_key').on(t.address),
    check(
      'mail_allowlist_entry_address_check',
      sql`${t.address} = lower(btrim(${t.address})) and length(${t.address}) between 3 and 254 and ${t.address} ~ '^[^@]+@[^@]+$'`,
    ),
    check('mail_allowlist_entry_note_check', sql`length(${t.note}) <= 200`),
  ],
);

export const capturedMail = tenantTable(
  'captured_mail',
  {
    origin: dataClass(
      'directory',
      text('origin').$type<CapturedMailOrigin>().notNull(),
    ),
    originId: dataClass('directory', uuid('origin_id')),
    reason: dataClass(
      'directory',
      text('reason').$type<CapturedMailReason>().notNull(),
    ),
    asOf: dataClass('directory', instant('as_of')),
    intendedRecipients: dataClass(
      'personal',
      text('intended_recipients').array().notNull(),
    ),
    fromHeader: dataClass('personal', text('from_header').notNull()),
    replyTo: dataClass('personal', text('reply_to').array().notNull()),
    subject: dataClass('personal', text('subject').notNull()),
    textBody: dataClass('personal', text('text_body').notNull()),
    htmlBody: dataClass('personal', text('html_body')),
    headers: dataClass(
      'personal',
      jsonb('headers').$type<Record<string, string>>().notNull(),
    ),
    idempotencyKey: dataClass('directory', text('idempotency_key')),
    capturedAt: dataClass('directory', instant('captured_at').notNull()),
  },
  (t) => [
    tenantUniqueIndex(t, 'captured_mail_idempotency_key')
      .on(t.idempotencyKey)
      .where(isNotNull(t.idempotencyKey)),
    // Mirrors CAPTURED_MAIL_ORIGINS and CAPTURED_MAIL_REASONS in @tactus/domain.
    check(
      'captured_mail_origin_check',
      sql`${t.origin} in ('report', 'reminder', 'list', 'notification')`,
    ),
    check(
      'captured_mail_reason_check',
      sql`${t.reason} in ('not_allowlisted', 'replay')`,
    ),
    check(
      'captured_mail_as_of_check',
      sql`(${t.reason} = 'replay') = (${t.asOf} is not null)`,
    ),
    check(
      'captured_mail_recipients_check',
      sql`cardinality(${t.intendedRecipients}) >= 1`,
    ),
  ],
);

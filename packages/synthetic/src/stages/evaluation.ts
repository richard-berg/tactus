import { truncateInstant } from '@tactus/db';
import type { GenerationStage } from './context.ts';

// The seed step also uses these fixed values. Never send mail to an input-supplied address.
export const evaluationMail = {
  allowed: 'op@example.test',
  from: 'reports@example.test',
  recipient: 'member@example.test',
  subject: 'Synthetic report',
  text: 'Synthetic rehearsal debrief',
} as const;

export const evaluationStage: GenerationStage = {
  name: 'evaluationMail',
  after: ['org'],
  generate(ctx) {
    const now = truncateInstant(ctx.anchor);
    ctx.rows.mailAllowlistEntry.push({
      orgId: ctx.orgId,
      id: ctx.newId(),
      address: evaluationMail.allowed,
      note: null,
      createdAt: now,
    });
    ctx.rows.capturedMail.push({
      orgId: ctx.orgId,
      id: ctx.newId(),
      origin: 'report',
      originId: ctx.newId(),
      reason: 'not_allowlisted',
      asOf: null,
      intendedRecipients: [evaluationMail.recipient],
      fromHeader: evaluationMail.from,
      replyTo: [],
      subject: evaluationMail.subject,
      textBody: evaluationMail.text,
      htmlBody: null,
      headers: {},
      idempotencyKey: null,
      capturedAt: now,
    });
    ctx.rows.messageTemplate.push({
      orgId: ctx.orgId,
      id: ctx.newId(),
      name: 'Rehearsal reminder',
      subject: '{{ event.title }}',
      body: 'Hello {{ recipient.first_name }}',
      kind: 'event_relative',
      catalogVersion: 1,
      updatedAt: now,
    });
  },
};

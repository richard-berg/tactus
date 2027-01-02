import { readFile } from 'node:fs/promises';
import { MailEnvelopeSchema, normalizeAddress } from '@tactus/domain';
import { z } from 'zod';
import { MailSendError, type OutboundMail } from './types.ts';

const addresses = z
  .array(MailEnvelopeSchema.shape.to.element.shape.address)
  .transform((entries) => new Set(entries.map(normalizeAddress)));
const policy = z.strictObject({
  recipients: addresses,
  // Require an explicit operator decision even outside the provider sandbox.
  sandbox: z.union([addresses, z.literal('disabled')]),
});

/** Read a single operator-controlled snapshot for this attempt, including retries.
 * Never retain addresses, reuse a stale decision or forward parser/filesystem errors. */
export async function checkStagingRecipients(
  path: string,
  { to, cc, bcc }: OutboundMail,
): Promise<void> {
  let current: z.output<typeof policy>;
  try {
    current = policy.parse(JSON.parse(await readFile(path, 'utf8')));
  } catch {
    throw new MailSendError('config');
  }
  for (const { address } of [...to, ...(cc ?? []), ...(bcc ?? [])]) {
    const recipient = normalizeAddress(address);
    if (
      !current.recipients.has(recipient) ||
      (current.sandbox !== 'disabled' && !current.sandbox.has(recipient))
    ) {
      // Never partially forward a mixed envelope or expose its denied headers.
      throw new MailSendError('rejected');
    }
  }
}

import type { Clock } from '@tactus/clock';
import { encodeInstant, uuidv7 } from '@tactus/db';
import { MailSendError, prepareMail, type MailProvider } from '@tactus/mail';
import type { Logger } from '@tactus/observability';
import { sql } from 'drizzle-orm';
import {
  PreviewRefused,
  SyntheticAddress,
  withPreviewMail,
  type Preview,
} from './storage.ts';

export function createDevMailProvider(
  deps: Preview & { clock: Clock; logger: Logger },
): MailProvider {
  const { clock, logger, config } = deps;
  return {
    kind: 'dev',
    async send(input) {
      try {
        const { mail, built } = await prepareMail(
          input,
          config.mail.allowedFromDomains,
        );
        const recipients = [
          ...mail.to,
          ...(mail.cc ?? []),
          ...(mail.bcc ?? []),
        ];
        if (
          mail.origin.kind !== 'platform' ||
          ![mail.from, ...recipients, ...(mail.replyTo ?? [])].every(
            ({ address }) => SyntheticAddress.safeParse(address).success,
          )
        )
          throw new PreviewRefused();

        const providerMessageId = await withPreviewMail(
          deps,
          'send',
          async (db) => {
            const id = uuidv7(clock);
            const addresses = recipients.map(({ address }) =>
              address.toLowerCase(),
            );
            await db.execute(sql`
            insert into tactus_dev.dev_mail_message
              (id, received_at, origin, to_addresses, subject, text_body)
            values (${id}, ${encodeInstant(clock.now())}, ${mail.origin.kind},
                    ${sql.param(addresses)}::text[], ${mail.subject}, ${mail.text})`);
            await db.execute(sql`
            delete from tactus_dev.dev_mail_message where id in (
              select id from tactus_dev.dev_mail_message
              order by ${newestFirst} offset 200
            )`);
            return id;
          },
        );
        logger.info(
          {
            provider: 'dev',
            origin: mail.origin.kind,
            stream: mail.stream,
            recipients: recipients.length,
            providerMessageId,
          },
          'mail sent',
        );
        return { providerMessageId, messageId: built.messageId };
      } catch (error) {
        // Drizzle and MIME errors may quote addresses, bodies or credentials.
        if (error instanceof PreviewRefused) {
          logger.error('dev mail refused: non-synthetic data');
          throw new MailSendError('config');
        }
        const failure =
          error instanceof MailSendError ? error : new MailSendError('config');
        logger.warn(
          { provider: 'dev', ...failure.details },
          'mail send failed',
        );
        throw failure;
      }
    },
  };
}

// Each insert has its own serialized transaction. For a tied instant on the
// disposable preview, xmin orders those inserts. UUIDv7 has random low bits.
export const newestFirst = sql`received_at desc, xmin::text::bigint desc, id desc`;

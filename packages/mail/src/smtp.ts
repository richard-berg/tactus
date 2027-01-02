// SMTP through nodemailer: the self-host default, and Mailpit locally (ADR-012, ADR-016).
import nodemailer from 'nodemailer';
import { checkStagingRecipients } from './staging.ts';
import { checkSmtpConfig, type SmtpConfig } from './config.ts';
import { createProvider } from './provider.ts';
import {
  MailSendError,
  type MailDeps,
  type MailErrorCode,
  type MailProvider,
} from './types.ts';

const TIMEOUT_MS = 10_000;

export interface SmtpMailProvider extends MailProvider {
  readonly kind: 'smtp';
  /** Closes the pooled connections. Later sends fail as `unavailable`. */
  close(): void;
}

function replyCode(status: number): MailErrorCode {
  if ([421, 450, 451, 452].includes(status)) return 'throttled';
  if (status < 500) return 'unavailable';
  return [530, 534, 535, 538].includes(status) ? 'auth_failed' : 'rejected';
}

/** From nodemailer's error code and the reply code only: its text quotes the server's reply. */
function smtpError(error: unknown): MailSendError {
  const { code, responseCode } = (error ?? {}) as {
    code?: unknown;
    responseCode?: unknown;
  };
  const status =
    typeof responseCode === 'number' && responseCode >= 400
      ? responseCode
      : undefined;
  // A failed TLS handshake or a refused STARTTLS, whatever the server replied.
  if (code === 'ETLS') return new MailSendError('unavailable', status);
  if (status !== undefined) {
    return new MailSendError(replyCode(status), status);
  }
  if (code === 'EAUTH') return new MailSendError('auth_failed');
  if (code === 'EENVELOPE' || code === 'EMESSAGE') {
    return new MailSendError('rejected');
  }
  return new MailSendError('unavailable');
}

export function createSmtpMailProvider(
  config: SmtpConfig,
  deps: MailDeps,
): SmtpMailProvider {
  const {
    host,
    port,
    security,
    user,
    password,
    allowedFromDomains,
    stagingPolicyFile,
  } = checkSmtpConfig(config);
  const transport = nodemailer.createTransport({
    pool: true,
    // The pool would otherwise send again after a dropped connection. Callers retry.
    maxRequeues: 0,
    host,
    port,
    secure: security === 'tls',
    requireTLS: security === 'starttls',
    ignoreTLS: security === 'none',
    tls: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
    ...(user === undefined || password === undefined
      ? {}
      : { auth: { user, pass: password } }),
    connectionTimeout: TIMEOUT_MS,
    greetingTimeout: TIMEOUT_MS,
    socketTimeout: TIMEOUT_MS,
    dnsTimeout: TIMEOUT_MS,
    disableFileAccess: true,
    disableUrlAccess: true,
    logger: false,
  });
  // Each failed send reports to its own caller; an unhandled 'error' would end the process.
  transport.on('error', () => {});
  let closed = false;

  const provider = createProvider({
    kind: 'smtp',
    allowedFromDomains,
    logger: deps.logger,
    async deliver(mail, built) {
      // A closed pool never answers.
      if (closed) throw new MailSendError('unavailable');
      if (stagingPolicyFile !== undefined)
        await checkStagingRecipients(stagingPolicyFile, mail);
      const to = [...mail.to, ...(mail.cc ?? []), ...(mail.bcc ?? [])];
      let refused: number;
      try {
        const info = await transport.sendMail({
          raw: Buffer.from(built.raw),
          envelope: {
            from: mail.from.address,
            to: to.map((entry) => entry.address),
          },
        });
        refused = info.rejected.length;
      } catch (error) {
        throw smtpError(error);
      }
      // Not the server's queue ID, which would be parsed from reply text that can echo input.
      return { id: built.messageId, refused };
    },
  });

  return {
    ...provider,
    close: () => {
      closed = true;
      transport.close();
    },
  };
}

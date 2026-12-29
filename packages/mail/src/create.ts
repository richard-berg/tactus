import type { MailConfig } from './config.ts';
import { createSesMailProvider } from './ses.ts';
import { createSmtpMailProvider } from './smtp.ts';
import { MailConfigError, type MailDeps, type MailProvider } from './types.ts';

/** The configured provider. An SMTP one holds connections until `close()`. */
export function createMailProvider(
  config: MailConfig,
  deps: MailDeps,
): MailProvider & { close?(): void } {
  // Only the API can check the preview database and construct this transport.
  if (config.provider === 'dev')
    throw new MailConfigError('TACTUS_MAIL_PROVIDER');
  return config.provider === 'ses'
    ? createSesMailProvider(config, deps)
    : createSmtpMailProvider(config, deps);
}

import type { MailConfig } from './config.ts';
import { createSesMailProvider } from './ses.ts';
import { createSmtpMailProvider } from './smtp.ts';
import type { MailDeps, MailProvider } from './types.ts';

/** The configured provider. An SMTP one holds connections until `close()`. */
export function createMailProvider(
  config: MailConfig,
  deps: MailDeps,
): MailProvider & { close?(): void } {
  return config.provider === 'ses'
    ? createSesMailProvider(config, deps)
    : createSmtpMailProvider(config, deps);
}

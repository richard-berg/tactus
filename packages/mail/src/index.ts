export {
  parseMailConfig,
  type MailConfig,
  type SesConfig,
  type SmtpConfig,
} from './config.ts';
export { createMailProvider } from './create.ts';
export { buildMime } from './mime.ts';
export { isOneClickPost, oneClickHeaders } from './one-click.ts';
export { prepareMail } from './provider.ts';
export { OutboundMailSchema } from './schema.ts';
export { createSesMailProvider, sesNames } from './ses.ts';
export { correlateSesFeedback } from './ses-feedback.ts';
export { createSmtpMailProvider, type SmtpMailProvider } from './smtp.ts';
export {
  MailConfigError,
  MailSendError,
  type MailAddress,
  type MailDeps,
  type MailErrorCode,
  type MailOrigin,
  type MailProvider,
  type OutboundMail,
  type SendResult,
} from './types.ts';
export * from './evaluation/index.ts';

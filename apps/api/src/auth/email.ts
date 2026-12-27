import type { OutboundMail } from '@tactus/mail';
import { IntlMessageFormat } from 'intl-messageformat';
import en from './messages/en.json' with { type: 'json' };

function format(message: string, locale: string, code: string): string {
  const result = new IntlMessageFormat(message, locale).format({ code });
  if (typeof result !== 'string') throw new Error('invalid auth message');
  return result;
}

export function renderSignInCode({
  code,
  locale,
}: {
  code: string;
  locale: string | null;
}): Pick<OutboundMail, 'subject' | 'text' | 'html'> {
  const language = locale === 'en' ? locale : 'en';
  const messages = en;

  if (!/^[0-9]{6}$/.test(code)) {
    throw new Error('invalid sign-in code format');
  }

  const emphasized = `<strong style="font-family:monospace;font-size:2em">${code}</strong>`;

  return {
    subject: format(messages.subject, language, code),
    text: format(messages.body, language, code),
    html: `<p>${format(messages.body, language, emphasized)}</p>`,
  };
}

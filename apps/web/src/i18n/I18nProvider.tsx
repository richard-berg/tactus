import { useEffect, type ReactNode } from 'react';
import { IntlProvider, type MessageFormatElement } from 'react-intl';
import { textDirection } from './locale.ts';

export type Messages =
  Record<string, string> | Record<string, MessageFormatElement[]>;

export type IntlErrorHandler = (error: Error) => void;

/** For tests: a missing translation or a formatting error fails the test. */
export const throwIntlError: IntlErrorHandler = (error) => {
  throw error;
};

/** Production shows the fallback text and carries on. */
const ignore: IntlErrorHandler = () => undefined;

export function I18nProvider(props: {
  locale: string;
  messages: Messages;
  onError?: IntlErrorHandler;
  children: ReactNode;
}) {
  const { locale, messages, onError = ignore, children } = props;
  useEffect(() => {
    const { lang, dir } = document.documentElement;
    document.documentElement.lang = locale;
    document.documentElement.dir = textDirection(locale);
    return () => {
      document.documentElement.lang = lang;
      document.documentElement.dir = dir;
    };
  }, [locale]);
  return (
    <IntlProvider
      locale={locale}
      defaultLocale="en"
      messages={messages}
      onError={onError}
    >
      {children}
    </IntlProvider>
  );
}

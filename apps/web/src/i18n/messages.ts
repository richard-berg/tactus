import catalog from './messages/en.json' with { type: 'json' };

/** `en.json` is the extracted source catalog; react-intl wants only each message's text. */
export const englishMessages: Record<string, string> = Object.fromEntries(
  Object.entries(catalog).map(([id, { defaultMessage }]) => [
    id,
    defaultMessage,
  ]),
);

import { renderToStaticMarkup } from 'react-dom/server';
import { FormattedMessage } from 'react-intl';
import { expect, test } from 'vitest';
import { I18nProvider, throwIntlError } from './I18nProvider.tsx';
import { englishMessages } from './messages.ts';

test('a missing translation is thrown in tests', () => {
  expect(() =>
    renderToStaticMarkup(
      <I18nProvider locale="de" messages={{}} onError={throwIntlError}>
        <FormattedMessage id="home.title-missing" defaultMessage="x" />
      </I18nProvider>,
    ),
  ).toThrow();
});

test('a formatting error is thrown in tests and ignored by default', () => {
  const broken = <FormattedMessage id="x.y" defaultMessage="Hello {name}" />;
  expect(() =>
    renderToStaticMarkup(
      <I18nProvider
        locale="en"
        messages={englishMessages}
        onError={throwIntlError}
      >
        {broken}
      </I18nProvider>,
    ),
  ).toThrow();
  expect(() =>
    renderToStaticMarkup(
      <I18nProvider locale="en" messages={englishMessages}>
        {broken}
      </I18nProvider>,
    ),
  ).not.toThrow();
});

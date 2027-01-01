import type { Problem } from '@tactus/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { ProblemNotice } from './components/ProblemNotice.tsx';
import { I18nProvider, throwIntlError } from './i18n/I18nProvider.tsx';
import { englishMessages } from './i18n/messages.ts';
import { problemMessage } from './problems.ts';

// Every slug in apps/api/src/problems.ts.
const SLUGS = [
  'passkey-failed',
  'malformed-request',
  'forbidden',
  'not-found',
  'payload-too-large',
  'unsupported-media-type',
  'validation-failed',
  'command-rejected',
  'time-travel-read-only',
  'rate-limited',
  'internal-error',
];

function problem(type: string): Problem {
  return {
    type,
    title: 'CANARY-TITLE',
    detail: 'CANARY-DETAIL',
    status: 400,
    instance: 'urn:uuid:01920000-0000-7000-8000-000000000070',
  };
}

test.each(SLUGS)('%s has its own message', (slug) => {
  expect(
    problemMessage(problem(`https://jointactus.com/problems/${slug}`)).id,
  ).toBe(`problem.${slug}`);
});

test.each([
  'https://jointactus.com/problems/brand-new',
  'https://jointactus.com/problems/constructor',
  'https://jointactus.com/problems/',
  'about:blank',
  '',
])('%j is unknown', (type) => {
  expect(problemMessage(problem(type)).id).toBe('problem.unknown');
});

test.each([...SLUGS, 'brand-new'])(
  'the rendered %s never includes title or detail, and shows the request ID',
  (slug) => {
    const html = renderToStaticMarkup(
      <I18nProvider
        locale="en"
        messages={englishMessages}
        onError={throwIntlError}
      >
        <ProblemNotice
          problem={problem(`https://jointactus.com/problems/${slug}`)}
        />
      </I18nProvider>,
    );
    expect(html).not.toContain('CANARY');
    expect(html).not.toContain('urn:uuid:');
    expect(html).toContain('01920000-0000-7000-8000-000000000070');
  },
);

test('each slug reads differently', () => {
  const texts = [...SLUGS, 'brand-new'].map(
    (slug) => problemMessage(problem(slug)).defaultMessage,
  );
  expect(new Set(texts).size).toBe(texts.length);
});

test.each([
  ['mail_allowlist_full', 'evaluation.allowlist.full'],
  ['replay_subject_required', 'evaluation.replay.subject-required'],
  ['replay_subject_not_allowed', 'evaluation.replay.subject-not-allowed'],
  ['replay_subject_type_mismatch', 'evaluation.replay.subject-type-mismatch'],
  ['constructor', 'problem.command-rejected'],
  ['unknown', 'problem.command-rejected'],
])('localizes %s only when it is a command rejection', (code, expected) => {
  expect(problemMessage({ ...problem('command-rejected'), code }).id).toBe(
    expected,
  );
  expect(problemMessage({ ...problem('forbidden'), code }).id).toBe(
    'problem.forbidden',
  );
});

test.each([
  [null, '1 minute'],
  ['invalid', '1 minute'],
  ['0', '1 minute'],
  ['-60', '1 minute'],
  ['60.5', '1 minute'],
  ['1', '1 minute'],
  ['60', '1 minute'],
  ['61', '2 minutes'],
  ['720', '12 minutes'],
])(
  'rounds Retry-After of %s seconds up to whole minutes',
  (retryAfter, expected) => {
    const html = renderToStaticMarkup(
      <I18nProvider
        locale="en"
        messages={englishMessages}
        onError={throwIntlError}
      >
        <ProblemNotice
          problem={problem('https://jointactus.com/problems/rate-limited')}
          retryAfter={retryAfter}
        />
      </I18nProvider>,
    );
    expect(html).toContain('Too many attempts. Try again in ' + expected + '.');
  },
);

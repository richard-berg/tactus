// @vitest-environment jsdom
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { englishMessages } from '../i18n/messages.ts';
import { ErrorBoundary } from './ErrorBoundary.tsx';

test('the root reports a render failure and shows the generic localized fallback', () => {
  const note = canary('render');
  const error = Object.assign(new Error('synthetic failure'), {
    attendanceNote: note,
  });
  function Broken(): never {
    throw error;
  }
  const element = document.createElement('div');
  const onCaughtError = vi.fn();
  const app = createRoot(element, { onCaughtError });
  try {
    flushSync(() => {
      app.render(
        <ErrorBoundary locale="en" messages={englishMessages}>
          <Broken />
        </ErrorBoundary>,
      );
    });
    expect(onCaughtError.mock.calls[0]?.[0]).toBe(error);
    expect(element.querySelector('[role="alert"]')?.textContent).toBe(
      'Something went wrong. Reload the page to try again.',
    );
    expectNoCanaries(element.textContent, [note]);
  } finally {
    app.unmount();
  }
});

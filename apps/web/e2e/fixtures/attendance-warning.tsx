import { useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { AttendanceAcknowledgement } from '@tactus/domain';
import { AttendanceWarning } from '../../src/attendance/AttendanceWarning.tsx';
import { Button } from '../../src/components/ui/button.tsx';
import { I18nProvider, throwIntlError } from '../../src/i18n/I18nProvider.tsx';
import '../../src/styles.css';

// In-memory synthetic interaction only, with no route or connection to an API.
const fixture = {
  choir: 'Copper Rail Chamber Singers',
  heading: 'Synthetic attendance review',
  review: 'Review change',
};
const operationId = '01920000-0000-7000-8000-000000000001';
const decisionId = '01920000-0000-7000-8000-000000000002';
const nextId = '01920000-0000-7000-8000-000000000003';
const attempts: AttendanceAcknowledgement[] = [];
let resolve: ((result: 'completed' | 'unavailable') => void) | undefined;
let reject: (() => void) | undefined;
function Example() {
  const [binding, setBinding] = useState<AttendanceAcknowledgement | null>(
    null,
  );
  useLayoutEffect(() => {
    Object.assign(window, {
      testWarning: {
        attempts,
        changeDecision: () => {
          setBinding({ operationId, decisionId: nextId });
        },
        changeProposal: () => {
          setBinding({ operationId: nextId, decisionId });
        },
        finish: (result: 'completed' | 'unavailable') => {
          resolve?.(result);
        },
        loseResponse: () => {
          reject?.();
        },
      },
    });
  }, []);
  return (
    <main className="mx-auto max-w-4xl p-6">
      <h1 className="text-2xl font-bold">{fixture.choir}</h1>
      <p className="my-4">{fixture.heading}</p>
      <Button
        onClick={() => {
          setBinding({ operationId, decisionId });
        }}
      >
        {fixture.review}
      </Button>
      {binding && (
        <AttendanceWarning
          binding={binding}
          proposal={
            binding.operationId === operationId
              ? 'Proposed change for Robin Lane'
              : 'Updated proposal for Robin Lane'
          }
          reason={
            binding.decisionId === decisionId
              ? 'Robin has 4 absence points this season. The policy asks for a check-in at 4 points.'
              : 'Robin now has 5 absence points this season.'
          }
          onContinue={(ack) => {
            attempts.push(ack);
            return new Promise((accept, fail) => {
              resolve = accept;
              reject = () => {
                fail(new Error('synthetic-private-detail'));
              };
            });
          }}
          onClose={() => {
            setBinding(null);
          }}
        />
      )}
    </main>
  );
}
createRoot(document.body).render(
  <I18nProvider locale="en" messages={{}} onError={throwIntlError}>
    <Example />
  </I18nProvider>,
);

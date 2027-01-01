import type { Problem } from '@tactus/api-client';
import {
  defineMessage,
  FormattedMessage,
  type MessageDescriptor,
} from 'react-intl';
import { problemMessage, retryMinutes } from '../problems.ts';

// Typed as a plain descriptor: react-intl can't infer `{id}` from the literal.
const requestIdMessage: MessageDescriptor = defineMessage({
  id: 'problem.request-id',
  defaultMessage: 'Request ID: {id}',
  description: 'The ID people quote when reporting an error.',
});

export function ProblemNotice({
  problem,
  retryAfter,
}: {
  problem: Problem;
  retryAfter?: string | null;
}) {
  return (
    <div className="text-muted">
      <p>
        <FormattedMessage
          {...problemMessage(problem)}
          values={{ minutes: retryMinutes(retryAfter) }}
        />
      </p>
      <p className="break-all">
        <FormattedMessage
          {...requestIdMessage}
          values={{
            id: (
              <span data-i18n-exempt>
                {problem.instance.replace(/^urn:uuid:/, '')}
              </span>
            ),
          }}
        />
      </p>
    </div>
  );
}

import { useQuery } from '@tanstack/react-query';
import { defineMessages, FormattedMessage } from 'react-intl';
import { useApi } from '../app/context.ts';
import { HealthError, healthQuery } from '../app/health.ts';
import { SignOut } from '../auth/SignOut.tsx';
import { ProblemNotice } from '../components/ProblemNotice.tsx';
import { Button } from '../components/ui/button.tsx';

const PRODUCT_NAME = 'Tactus';

const messages = defineMessages({
  checking: {
    id: 'home.checking',
    defaultMessage: 'Checking the server…',
    description: 'Shown while asking whether the server is up.',
  },
  reachable: {
    id: 'home.reachable',
    defaultMessage: 'The server is reachable',
    description: 'The server answered.',
  },
  unreachable: {
    id: 'home.unreachable',
    defaultMessage: 'We can’t reach the server right now.',
    description: 'The server didn’t answer.',
  },
  retry: {
    id: 'home.try-again',
    defaultMessage: 'Try again',
    description: 'Button that asks the server again.',
  },
});

export function HomePage() {
  const health = useQuery(healthQuery(useApi()));
  const problem =
    health.error instanceof HealthError ? health.error.problem : undefined;
  // TanStack Query drops the error while it retries. Keep the button mounted, and with it the focus.
  const failed = !health.isSuccess && health.errorUpdateCount > 0;
  const unreachable = failed && !health.isFetching;
  return (
    <>
      <h1 className="mb-4 text-2xl font-bold" data-i18n-exempt>
        {PRODUCT_NAME}
      </h1>
      <div role="status">
        <p className={unreachable ? 'text-danger' : undefined}>
          <FormattedMessage
            {...(unreachable
              ? messages.unreachable
              : health.isSuccess
                ? messages.reachable
                : messages.checking)}
          />
        </p>
      </div>
      {failed && (
        <div className="mt-4 flex flex-col items-start gap-4">
          <Button onClick={() => void health.refetch()}>
            <FormattedMessage {...messages.retry} />
          </Button>
          {problem && <ProblemNotice problem={problem} />}
        </div>
      )}
      <SignOut />
    </>
  );
}

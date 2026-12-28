import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { FormattedMessage } from 'react-intl';
import { useApi } from '../app/context.ts';
import { Button } from '../components/ui/button.tsx';
import { messages } from './messages.ts';
import { sessionQuery } from './session.ts';

export function SignOut() {
  const api = useApi();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // Recheck when a tab becomes visible again, e.g. after another tab signed out.
  useQuery({ ...sessionQuery(api), refetchOnMount: false });

  async function signOut() {
    setBusy(true);
    setFailed(false);
    try {
      const { response } = await api.DELETE('/api/v1/session');
      if (!response.ok) throw new Error('Sign-out failed');
      queryClient.clear();
      await navigate({ to: '/sign-in', replace: true });
    } catch {
      setFailed(true);
      setBusy(false);
    }
  }

  return (
    <div className="mt-6">
      <Button variant="outline" disabled={busy} onClick={() => void signOut()}>
        <FormattedMessage {...messages.signout} />
      </Button>
      {failed && (
        <p role="alert">
          <FormattedMessage {...messages.offline} />
        </p>
      )}
    </div>
  );
}

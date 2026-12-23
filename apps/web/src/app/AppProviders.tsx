import type { Clock } from '@tactus/clock';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import {
  I18nProvider,
  type IntlErrorHandler,
  type Messages,
} from '../i18n/I18nProvider.tsx';
import { ApiContext, ClockContext } from './context.ts';
import type { ApiClient } from './health.ts';

export function ClockProvider(props: { clock: Clock; children: ReactNode }) {
  return <ClockContext value={props.clock}>{props.children}</ClockContext>;
}

export function AppProviders(props: {
  clock: Clock;
  api: ApiClient;
  queryClient: QueryClient;
  locale: string;
  messages: Messages;
  onIntlError?: IntlErrorHandler;
  children: ReactNode;
}) {
  return (
    <ClockProvider clock={props.clock}>
      <ApiContext value={props.api}>
        <QueryClientProvider client={props.queryClient}>
          <I18nProvider
            locale={props.locale}
            messages={props.messages}
            {...(props.onIntlError ? { onError: props.onIntlError } : {})}
          >
            {props.children}
          </I18nProvider>
        </QueryClientProvider>
      </ApiContext>
    </ClockProvider>
  );
}

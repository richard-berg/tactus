import type { Clock } from '@tactus/clock';
import { createContext, useContext } from 'react';
import type { ApiClient } from './health.ts';

export const ClockContext = createContext<Clock | undefined>(undefined);
export const ApiContext = createContext<ApiClient | undefined>(undefined);

/** The injected clock: the only way a component reads the time (ADR-024). */
export function useClock(): Clock {
  const clock = useContext(ClockContext);
  if (clock === undefined) throw new Error('no clock provider above');
  return clock;
}

export function useApi(): ApiClient {
  const api = useContext(ApiContext);
  if (api === undefined) throw new Error('no API client provider above');
  return api;
}

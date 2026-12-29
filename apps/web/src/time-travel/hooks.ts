import { FixedClock, type Temporal } from '@tactus/clock';
import { createContext, useContext, useSyncExternalStore } from 'react';
import { useClock } from '../app/context.ts';
import { useOrg } from '../org/index.ts';
import type { TimeTravelState } from './state.ts';

export const TimeTravelContext = createContext<TimeTravelState | null>(null);

export function useSelection(orgId: string) {
  const state = useContext(TimeTravelContext);
  if (!state) throw new Error('Missing time travel provider');
  const read = () => state.snapshot(orgId);
  const snapshot = useSyncExternalStore(state.subscribe, read, read);
  return { ...snapshot, state };
}

export function useTimeTravel() {
  const { id } = useOrg();
  const { state, asOf, applied } = useSelection(id);
  return {
    asOf,
    applied,
    enter: (instant: Temporal.Instant) => {
      state.set(id, instant);
    },
    exit: () => {
      state.clear(id);
    },
  };
}

export function useAsOfClock() {
  const wallClock = useClock();
  const { asOf } = useTimeTravel();
  return asOf ? new FixedClock(asOf) : wallClock;
}

export function useReadOnly() {
  return useTimeTravel().asOf !== null;
}

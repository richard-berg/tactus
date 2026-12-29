import type { ComponentType } from 'react';

import { TimeTravelBanner } from '../time-travel/TimeTravelBanner.tsx';

export interface ShellBanner {
  id: string;
  order: number;
  Component: ComponentType;
}

export const shellBanners: readonly ShellBanner[] = [
  { id: 'time-travel', order: 0, Component: TimeTravelBanner },
];

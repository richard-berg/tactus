import type { ComponentType } from 'react';

export interface ShellBanner {
  id: string;
  order: number;
  Component: ComponentType;
}

export const shellBanners: readonly ShellBanner[] = [];

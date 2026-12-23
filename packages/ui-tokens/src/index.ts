/**
 * Design tokens shared by web and, later, mobile. `tokens.css` is generated from these
 * (`generate:css`). `index.test.ts` checks the contrast of each color pair.
 */
export interface ColorScheme {
  readonly bg: string;
  readonly surface: string;
  readonly text: string;
  readonly textMuted: string;
  readonly border: string;
  readonly accent: string;
  readonly onAccent: string;
  readonly danger: string;
  readonly warning: string;
  readonly success: string;
  readonly focusRing: string;
}

export const color: {
  readonly light: ColorScheme;
  readonly dark: ColorScheme;
} = {
  light: {
    bg: '#ffffff',
    surface: '#f3f4f6',
    text: '#16181d',
    textMuted: '#4a5160',
    border: '#6f7687',
    accent: '#1d4ed8',
    onAccent: '#ffffff',
    danger: '#b42318',
    warning: '#8a4b00',
    success: '#0b6b3a',
    focusRing: '#1d4ed8',
  },
  dark: {
    bg: '#111318',
    surface: '#1b1e26',
    text: '#eef0f4',
    textMuted: '#b4bac6',
    border: '#737b8e',
    accent: '#8ab4ff',
    onAccent: '#0b1220',
    danger: '#ff9a92',
    warning: '#f0b45a',
    success: '#6fd69a',
    focusRing: '#8ab4ff',
  },
};

export const font = {
  /** System fonts only: no web fonts to download. */
  family: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  size: {
    sm: '1rem',
    /** 18px at the browser's default root size: large by default (ADR-032). */
    base: '1.125rem',
    lg: '1.25rem',
    xl: '1.5rem',
    '2xl': '1.875rem',
  },
} as const;

export const space = {
  '1': '0.25rem',
  '2': '0.5rem',
  '3': '0.75rem',
  '4': '1rem',
  '6': '1.5rem',
  '8': '2rem',
} as const;

export const radius = {
  sm: '0.25rem',
  md: '0.5rem',
  lg: '0.75rem',
} as const;

/** The smallest tap target: 44px (ADR-032). */
export const minTarget = '2.75rem';

export const SUPPORTED_LOCALES = ['en', 'en-US', 'en-GB'] as const;

/** The supported spelling of `tag`, matched exactly and then by its language subtag. */
function match(tag: string, supported: readonly string[]): string | undefined {
  const find = (wanted: string): string | undefined =>
    supported.find((s) => s.toLowerCase() === wanted.toLowerCase());
  return find(tag) ?? find(tag.split('-')[0] ?? '');
}

export interface LocaleInput {
  /** The person's UI locale, which overrides the org's (ADR-032). */
  person?: string | null;
  org?: string | null;
  /** `navigator.languages`, most preferred first. */
  browser: readonly string[];
  supported: readonly string[];
}

/** The first supported locale of person, org, and browser, else `en`. */
export function resolveLocale(input: LocaleInput): string {
  for (const tag of [input.person, input.org, ...input.browser]) {
    if (!tag) continue;
    const found = match(tag, input.supported);
    if (found !== undefined) return found;
  }
  return 'en';
}

/** A person's display zone defaults to the device's (ADR-025). */
export function resolveTimeZone(preferred?: string | null): string {
  return preferred ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** `?locale=`, honored only by builds that carry the pseudo-locale, for the end-to-end check. */
export function requestedLocale(
  search: string,
  supported: readonly string[],
): string | undefined {
  if (!supported.includes('en-XA')) return undefined;
  const wanted = new URLSearchParams(search).get('locale');
  return supported.find((s) => s === wanted);
}

export function textDirection(tag: string): 'ltr' | 'rtl' {
  // Not in every TypeScript lib or browser.
  const locale: Intl.Locale & {
    getTextInfo?: () => { direction?: string | undefined };
  } = new Intl.Locale(tag);
  return locale.getTextInfo?.().direction === 'rtl' ? 'rtl' : 'ltr';
}

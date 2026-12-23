// Exact arithmetic on non-negative decimal strings, as scaled integers (#34, decision 7). Credits
// have 3 decimals and weights 2, so a product is a whole number of 1e-5 units, and so is any sum of
// them. Plain numbers hold those exactly up to 9e10 points, far above any total here.

export const CREDIT_SCALE = 1000;
export const WEIGHT_SCALE = 100;
export const PRODUCT_SCALE = CREDIT_SCALE * WEIGHT_SCALE;

/** A non-negative decimal string as an integer number of `1 / scale` units. */
export function scaled(value: string, scale: number): number {
  const match = /^(\d+)(?:\.(\d*))?$/.exec(value.trim());
  if (!match) throw new TypeError('expected a non-negative decimal string');
  const digits = Math.log10(scale);
  const fraction = (match[2] ?? '').padEnd(digits, '0');
  if (fraction.length > digits && /[1-9]/.test(fraction.slice(digits))) {
    throw new TypeError('too many decimal places');
  }
  return Number(match[1]) * scale + Number(fraction.slice(0, digits) || '0');
}

/** `units / PRODUCT_SCALE` as a normalized decimal string: `'0'`, `'0.5'`, `'2'`. */
export function fromUnits(units: number): string {
  const sign = units < 0 ? '-' : '';
  const abs = Math.abs(units);
  const whole = Math.floor(abs / PRODUCT_SCALE);
  const fraction = String(abs % PRODUCT_SCALE)
    .padStart(5, '0')
    .replace(/0+$/, '');
  return `${sign}${String(whole)}${fraction ? `.${fraction}` : ''}`;
}

/** `a + b`, normalized. */
export function addDecimals(a: string, b: string): string {
  return fromUnits(scaled(a, PRODUCT_SCALE) + scaled(b, PRODUCT_SCALE));
}

/** Negative, zero, or positive as `a` is less than, equal to, or greater than `b`. */
export function compareDecimals(a: string, b: string): number {
  return scaled(a, PRODUCT_SCALE) - scaled(b, PRODUCT_SCALE);
}

// The generator's only randomness: sfc32 seeded by cyrb128, both public-domain and integer-only, so
// a seed gives the same stream on every platform.

/** Four 32-bit words hashed from `text` (cyrb128). */
function cyrb128(text: string): [number, number, number, number] {
  let h1 = 1779033703;
  let h2 = 3144134277;
  let h3 = 1013904242;
  let h4 = 2773480762;
  for (let i = 0; i < text.length; i++) {
    const k = text.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4;
  return [h1 >>> 0, (h2 ^ h1) >>> 0, (h3 ^ h1) >>> 0, (h4 ^ h1) >>> 0];
}

export interface Rng {
  /** A uniform unsigned 32-bit integer. */
  next(): number;
  /** An integer in `[min, max]`. */
  int(min: number, max: number): number;
  /** True with probability `p`. */
  chance(p: number): boolean;
  pick<T>(items: readonly T[]): T;
  /** `count` of `items`, without repeats, in random order. */
  sample<T>(items: readonly T[], count: number): T[];
  /** An independent stream, which depends only on this stream's seed and `label`, not on its draws. */
  fork(label: string): Rng;
}

export function createRng(seed: string): Rng {
  let [a, b, c, d] = cyrb128(seed);
  const next = (): number => {
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return t >>> 0;
  };
  const int = (min: number, max: number) =>
    min + Math.floor((next() / 0x1_0000_0000) * (max - min + 1));
  const pick = <T>(items: readonly T[]): T => {
    const item = items[int(0, items.length - 1)];
    if (item === undefined) throw new RangeError('pick() from an empty list');
    return item;
  };
  return {
    next,
    int,
    pick,
    chance: (p) => next() / 0x1_0000_0000 < p,
    sample: <T>(items: readonly T[], count: number): T[] => {
      const rest = [...items];
      const taken: T[] = [];
      while (taken.length < count && rest.length > 0) {
        taken.push(...rest.splice(int(0, rest.length - 1), 1));
      }
      return taken;
    },
    fork: (label) => createRng(`${seed}\u0000${label}`),
  };
}

/**
 * A UUIDv7 laid out as `uuidv7()` in @tactus/db (48 bits of milliseconds, version 7, variant 10),
 * with its random bits from `rng`. For plan IDs, which only link rows within a plan.
 */
export function seededUuidv7(rng: Rng, ms: number): string {
  if (!Number.isInteger(ms) || ms < 0 || ms >= 2 ** 48) {
    throw new RangeError(
      'seededUuidv7(): milliseconds must be an unsigned 48-bit integer',
    );
  }
  const word = () => rng.next().toString(16).padStart(8, '0');
  const time = ms.toString(16).padStart(12, '0');
  const random = `${word()}${word()}${word()}`;
  const variant = (8 + (rng.next() % 4)).toString(16);
  return `${time.slice(0, 8)}-${time.slice(8)}-7${random.slice(0, 3)}-${variant}${random.slice(3, 6)}-${random.slice(6, 18)}`;
}

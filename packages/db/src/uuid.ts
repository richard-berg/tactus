import type { Clock } from '@tactus/clock';

const MAX_TIMESTAMP = 2 ** 48 - 1;

/**
 * A new RFC 9562 UUIDv7 (ADR-004): 48 bits of `clock.now()` in Unix milliseconds, then 74 random bits
 * from `crypto.getRandomValues`. There's no counter, so IDs made in the same millisecond aren't ordered.
 * Assign it explicitly; there's no column or SQL default.
 */
export function uuidv7(clock: Clock): string {
  const ms = clock.now().epochMilliseconds;
  if (!(ms >= 0 && ms <= MAX_TIMESTAMP)) {
    throw Object.assign(
      new RangeError(
        'uuidv7(): the clock is outside the 48-bit millisecond range',
      ),
      { ms },
    );
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes.subarray(6));
  const view = new DataView(bytes.buffer);
  view.setUint16(0, Math.floor(ms / 2 ** 32));
  view.setUint32(2, ms % 2 ** 32);
  view.setUint8(6, 0x70 | (view.getUint8(6) & 0x0f));
  view.setUint8(8, 0x80 | (view.getUint8(8) & 0x3f));
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(
    '',
  );
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

import { Temporal } from '@tactus/clock';

/** "Now" in the generated world, unless an option says otherwise. */
export const SYNTHETIC_ANCHOR: Temporal.Instant = Temporal.Instant.from(
  '2027-01-20T00:00:00Z',
);

/** Every `sensitive` value any generation stage produces starts with this. */
export const SYNTHETIC_SENSITIVE_PREFIX = 'SYNTHETIC-SENSITIVE: ';

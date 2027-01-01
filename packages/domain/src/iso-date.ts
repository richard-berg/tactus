import { Temporal } from '@tactus/clock';
import { z } from 'zod';

/** Require both ISO calendar syntax and a date Temporal can represent. */
export function isoDate(error: string) {
  return z.iso.date({ error }).refine(
    (value) => {
      try {
        Temporal.PlainDate.from(value, { overflow: 'reject' });
        return true;
      } catch {
        return false;
      }
    },
    { error },
  );
}

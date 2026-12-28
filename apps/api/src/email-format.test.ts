import { expect, test } from 'vitest';
import { z } from 'zod';
import { toValidationErrors } from './problems.ts';

test('email-format errors state the ASCII restriction without quoting the address', () => {
  const result = z
    .object({ email: z.email() })
    .safeParse({ email: 'hélène@example.test' });
  if (result.success)
    throw new Error('Expected international address rejection');
  expect(toValidationErrors('json', result.error)).toEqual([
    {
      pointer: '/body/email',
      code: 'invalid_format',
      message:
        'Enter a valid email address using ASCII characters only. Internationalized email addresses are not supported.',
    },
  ]);
});

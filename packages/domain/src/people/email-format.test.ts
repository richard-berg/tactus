import { expect, test } from 'vitest';
import { ProfileFieldsPatch } from './index.ts';

test('email accepts ASCII before folding case, not Unicode lookalikes', () => {
  expect(
    ProfileFieldsPatch.parse({ email: ' KATE@Example.test ' }),
  ).toMatchObject({ email: 'kate@example.test' });
  for (const email of ['Kate@example.test', 'kate@éxample.test']) {
    const result = ProfileFieldsPatch.safeParse({ email });
    if (result.success)
      throw new Error('Expected ASCII-only address validation');
    expect(result.error.issues[0]?.message).toContain('ASCII');
    expect(result.error.issues[0]?.message).not.toContain(email);
  }
});

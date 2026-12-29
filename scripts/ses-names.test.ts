import { expect, test } from 'vitest';
import { sesNames } from '../packages/mail/src/index.ts';
import golden from '../infra/modules/ses/tests/names.golden.json' with { type: 'json' };

test('SES tenant and configuration set names agree with OpenTofu', () => {
  expect(
    sesNames(golden.namePrefix, { kind: 'platform', purpose: 'auth' }),
  ).toStrictEqual(golden.platform);
  expect(Object.keys(golden.orgs)).toHaveLength(2);
  for (const [orgId, names] of Object.entries(golden.orgs)) {
    expect(sesNames(golden.namePrefix, { kind: 'org', orgId })).toStrictEqual(
      names,
    );
  }
});

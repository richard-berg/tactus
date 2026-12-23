// Run in its own process by limits.test.ts, with proxy variables set from startup.
import { GuardError } from '../index.ts';
import { testClient } from './client.ts';

const client = testClient([Number(process.env['TARGET_PORT'])]);
try {
  const response = await client.fetch(process.env['TARGET_URL'] ?? '');
  await response.text();
  process.stdout.write(String(response.status));
} catch (error) {
  process.stdout.write(error instanceof GuardError ? error.code : 'other');
}

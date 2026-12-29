// The operator's real-send check (#77, #155): one plain-text platform message.
import { platformOnly } from './evaluation/index.ts';
import { parseArgs } from 'node:util';
import { parseMailConfig } from './config.ts';
import { createMailProvider } from './create.ts';
import type { MailDeps, SendResult } from './types.ts';

const USAGE = 'usage: send-test --to <address> [--from <address>]';

export async function sendTest(
  env: Record<string, string | undefined>,
  args: string[],
  deps: MailDeps,
): Promise<SendResult> {
  let values: { to?: string; from?: string };
  try {
    ({ values } = parseArgs({
      args: args[0] === '--' ? args.slice(1) : args,
      options: { to: { type: 'string' }, from: { type: 'string' } },
    }));
  } catch {
    // parseArgs quotes the argument, which may be an address.
    throw new Error(USAGE);
  }
  if (values.to === undefined) throw new Error(USAGE);
  const config = parseMailConfig(env);
  const provider = createMailProvider(config, deps);
  try {
    const result = await platformOnly(provider).send({
      origin: { kind: 'platform', purpose: 'auth' },
      stream: 'transactional',
      from: {
        address: values.from ?? `notify@${config.allowedFromDomains[0] ?? ''}`,
        name: 'Tactus',
      },
      to: [{ address: values.to }],
      subject: 'Tactus test message',
      text: 'This is a test message from Tactus.',
    });
    deps.logger.info({ ...result }, 'test message sent');
    return result;
  } finally {
    provider.close?.();
  }
}

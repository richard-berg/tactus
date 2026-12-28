import { setTimeout as delay } from 'node:timers/promises';

async function read(path: string): Promise<unknown> {
  const response = await fetch(
    new URL(path, process.env['TACTUS_E2E_MAILPIT']),
    {
      signal: AbortSignal.timeout(5000),
    },
  );
  if (!response.ok) throw new Error('Mailpit did not respond');
  return response.json();
}

async function inbox(address: string) {
  const query = new URLSearchParams({ query: 'to:' + address, limit: '500' });
  const result = await read('/api/v1/search?' + query.toString());
  if (
    !result ||
    typeof result !== 'object' ||
    !('messages' in result) ||
    !Array.isArray(result.messages)
  ) {
    throw new Error('Unexpected Mailpit search response');
  }
  const message: unknown = result.messages[0];
  const latest =
    message &&
    typeof message === 'object' &&
    'ID' in message &&
    typeof message.ID === 'string'
      ? message.ID
      : undefined;
  if (result.messages.length >= 500)
    throw new Error('Too many test emails for the inbox cursor');
  return { latest, count: result.messages.length };
}

export async function messagesTo(address: string) {
  return (await inbox(address)).count;
}

/** Pass the pre-send message count as the cursor; no clock synchronization is needed. */
export async function latestCode(
  address: string,
  { after }: { after: number },
) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const { count, latest } = await inbox(address);
    if (count > after && latest) {
      const mail = await read('/api/v1/message/' + encodeURIComponent(latest));
      if (
        mail &&
        typeof mail === 'object' &&
        'Text' in mail &&
        typeof mail.Text === 'string'
      ) {
        const code = mail.Text.match(/\b\d{6}\b/u)?.[0];
        if (code) return code;
      }
      throw new Error('No code in the captured email');
    }
    await delay(100);
  }
  throw new Error('Timed out waiting for mail');
}

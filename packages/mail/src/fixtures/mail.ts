// Synthetic messages and dependencies for the tests.
import { FixedClock, Temporal } from '@tactus/clock';
import { createLogger, redactionPolicy } from '@tactus/observability';
import { captureLogs } from '@tactus/observability/testing';
import { createSesMailProvider } from '../ses.ts';
import type { MailDeps, OutboundMail } from '../types.ts';

export const ORG_ID = '01920000-0000-7000-8000-000000007f02';
export const NOW = '2026-12-23T10:11:12.345Z';
export const ALLOWED = ['mail.example.test'];

export function mail(overrides: Partial<OutboundMail> = {}): OutboundMail {
  return {
    origin: { kind: 'org', orgId: ORG_ID },
    stream: 'transactional',
    from: { address: 'notify@mail.example.test', name: 'Synthetic Choir' },
    to: [{ address: 'member@example.test', name: 'Synthetic Member' }],
    subject: 'Rehearsal moved',
    text: 'The rehearsal is at seven.',
    ...overrides,
  };
}

export function testDeps(fetch: MailDeps['fetch'] = unreachable) {
  const logs = captureLogs();
  const clock = new FixedClock(Temporal.Instant.from(NOW));
  const logger = createLogger({
    clock,
    policy: redactionPolicy([]),
    destination: logs.destination,
  });
  return { deps: { clock, logger, fetch } satisfies MailDeps, logs };
}

const unreachable = () => Promise.reject(new Error('unexpected fetch'));

export interface Recorded {
  request: Request;
  body: string;
}

/** A `deps.fetch` that records each request and answers with `respond()`. */
export function fakeFetch(
  respond: () => Response | Promise<Response> = () =>
    Response.json({ MessageId: 'ses-message-1' }),
) {
  const requests: Recorded[] = [];
  const fetch = async (request: Request) => {
    requests.push({ request, body: await request.clone().text() });
    return respond();
  };
  return { requests, fetch };
}

export const sesConfig = {
  region: 'us-east-1',
  accessKeyId: 'AKIASYNTHETIC',
  secretAccessKey: 'synthetic-secret-key',
  namePrefix: 'tactus-test',
  allowedFromDomains: ALLOWED,
};

// This fixture gives drills a recorder with no configurable network transport.
export function recordSesRequests() {
  const transport = fakeFetch(() =>
    Response.json({
      MessageId: `synthetic-message-${String(transport.requests.length)}`,
    }),
  );
  const provider = createSesMailProvider(
    sesConfig,
    testDeps(transport.fetch).deps,
  );
  return {
    send: (message: OutboundMail) => provider.send(message),
    requests: transport.requests,
  };
}

export const smtpConfig = (port: number) => ({
  host: '127.0.0.1',
  port,
  security: 'none' as const,
  allowInsecure: true,
  allowedFromDomains: ALLOWED,
});

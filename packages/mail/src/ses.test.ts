import { GuardError } from '@tactus/http-guard';
import { describe, expect, test, vi } from 'vitest';
import {
  fakeFetch,
  mail,
  NOW,
  ORG_ID,
  sesConfig,
  testDeps,
} from './fixtures/mail.ts';
import { createSesMailProvider, MailSendError, sesNames } from './index.ts';

const built = vi.hoisted(() => [] as { raw: Uint8Array; messageId: string }[]);
vi.mock('./mime.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('./mime.ts')>();
  return {
    ...original,
    buildMime: async (...args: Parameters<typeof original.buildMime>) => {
      const result = await original.buildMime(...args);
      built.push(result);
      return result;
    },
  };
});

const provider = (fetch: Parameters<typeof testDeps>[0]) =>
  createSesMailProvider(sesConfig, testDeps(fetch).deps);

interface Body {
  Content: { Raw: { Data: string } };
  Destination: Record<string, string[]>;
  FromEmailAddress: string;
  EmailTags: { Name: string; Value: string }[];
  TenantName?: string;
  ConfigurationSetName: string;
}

describe('SES', () => {
  test('one send is one signed POST with the raw message', async () => {
    const { fetch, requests } = fakeFetch();
    const result = await provider(fetch).send(
      mail({
        cc: [{ address: 'cc@example.test' }],
        bcc: [{ address: 'bcc@example.test' }],
        tags: { kind: 'digest' },
      }),
    );
    expect(requests).toHaveLength(1);
    const [{ request, body } = {}] = requests;
    expect(request?.method).toBe('POST');
    expect(request?.url).toBe(
      'https://email.us-east-1.amazonaws.com/v2/email/outbound-emails',
    );
    // A redirect must not carry the signature elsewhere.
    expect(request?.redirect).toBe('error');
    expect(request?.headers.get('content-type')).toBe('application/json');
    expect(request?.headers.get('x-amz-date')).toBe(
      NOW.replace(/[-:]|\.\d+/g, ''),
    );
    expect(request?.headers.get('authorization')).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIASYNTHETIC\/20261223\/us-east-1\/ses\/aws4_request, SignedHeaders=[a-z0-9;-]+, Signature=[0-9a-f]{64}$/,
    );
    const json = JSON.parse(body ?? '') as Body;
    expect(json.Content.Raw.Data).toBe(
      Buffer.from(built.at(-1)?.raw ?? []).toString('base64'),
    );
    expect(json.Destination).toEqual({
      ToAddresses: ['member@example.test'],
      CcAddresses: ['cc@example.test'],
      BccAddresses: ['bcc@example.test'],
    });
    expect(json.FromEmailAddress).toBe('notify@mail.example.test');
    expect(json.EmailTags).toEqual([
      { Name: 'kind', Value: 'digest' },
      { Name: 'origin', Value: 'org' },
      { Name: 'stream', Value: 'transactional' },
    ]);
    expect(result).toEqual({
      providerMessageId: 'ses-message-1',
      messageId: built.at(-1)?.messageId,
    });
  });

  test("a caller's tags can't replace origin or stream", async () => {
    const { fetch, requests } = fakeFetch();
    await provider(fetch).send(
      mail({ tags: { origin: 'platform', stream: 'list' } }),
    );
    expect((JSON.parse(requests[0]?.body ?? '') as Body).EmailTags).toEqual([
      { Name: 'origin', Value: 'org' },
      { Name: 'stream', Value: 'transactional' },
    ]);
  });

  test("an org message goes through the org's tenant and configuration set", async () => {
    const { fetch, requests } = fakeFetch();
    await provider(fetch).send(mail());
    expect(JSON.parse(requests[0]?.body ?? '')).toMatchObject({
      TenantName: `tactus-test-org-${ORG_ID}`,
      ConfigurationSetName: `tactus-test-org-${ORG_ID}-tx`,
    });
  });

  const lowercaseId = '0192abcd-0000-7000-8000-000000007f02';
  const spellings = [
    lowercaseId,
    lowercaseId.toUpperCase(),
    '0192AbCd-0000-7000-8000-000000007f02',
  ];

  test.each(spellings)(
    'sesNames() lowercases only the org UUID %s',
    (orgId) => {
      expect(sesNames('Tactus-Test', { kind: 'org', orgId })).toEqual({
        tenantName: `Tactus-Test-org-${lowercaseId}`,
        configurationSetName: `Tactus-Test-org-${lowercaseId}-tx`,
      });
    },
  );

  test.each(spellings)(
    'sends the same SES names for org UUID %s',
    async (orgId) => {
      const { fetch, requests } = fakeFetch();
      await provider(fetch).send(mail({ origin: { kind: 'org', orgId } }));
      expect(JSON.parse(requests[0]?.body ?? '')).toMatchObject({
        TenantName: `tactus-test-org-${lowercaseId}`,
        ConfigurationSetName: `tactus-test-org-${lowercaseId}-tx`,
      });
    },
  );

  test('a platform message has no tenant', async () => {
    const { fetch, requests } = fakeFetch();
    await provider(fetch).send(
      mail({ origin: { kind: 'platform', purpose: 'auth' } }),
    );
    const json = JSON.parse(requests[0]?.body ?? '') as Body;
    expect(json.ConfigurationSetName).toBe('tactus-test-platform-tx');
    expect(json).not.toHaveProperty('TenantName');
    expect(json.EmailTags).toContainEqual({
      Name: 'origin',
      Value: 'platform',
    });
  });

  test('sesNames() stays within 64 characters with the longest prefix', () => {
    const prefix = 'p'.repeat(20);
    expect(sesNames(prefix, { kind: 'org', orgId: ORG_ID })).toEqual({
      tenantName: `${prefix}-org-${ORG_ID}`,
      configurationSetName: `${prefix}-org-${ORG_ID}-tx`,
    });
    expect(
      sesNames(prefix, { kind: 'org', orgId: ORG_ID }).configurationSetName,
    ).toHaveLength(64);
    expect(sesNames(prefix, { kind: 'platform', purpose: 'auth' })).toEqual({
      configurationSetName: `${prefix}-platform-tx`,
    });
  });

  const reply = (status: number, type?: string) => () =>
    new Response('{"message":"remote text"}', {
      status,
      headers: type === undefined ? {} : { 'x-amzn-ErrorType': type },
    });

  test.each([
    [reply(400, 'MessageRejected'), 'rejected', false, 400],
    [reply(400, 'MailFromDomainNotVerifiedException'), 'rejected', false, 400],
    [
      reply(400, 'BadRequestException:http://internal.amazon.com/'),
      'rejected',
      false,
      400,
    ],
    [reply(403), 'auth_failed', false, 403],
    [reply(403, 'AccessDeniedException'), 'auth_failed', false, 403],
    [reply(404, 'NotFoundException'), 'config', false, 404],
    [reply(429), 'throttled', true, 429],
    [reply(400, 'ThrottlingException'), 'throttled', true, 400],
    [reply(408, 'RequestTimeoutException'), 'unavailable', true, 408],
    [reply(401, 'NotAuthorized'), 'auth_failed', false, 401],
    [reply(400, 'TooManyRequestsException'), 'throttled', true, 400],
    [
      reply(400, 'com.amazonaws.sesv2#LimitExceededException'),
      'throttled',
      true,
      400,
    ],
    [reply(400, 'SendingPausedException'), 'unavailable', true, 400],
    [reply(400, 'AccountSuspendedException'), 'unavailable', true, 400],
    [reply(500), 'unavailable', true, 500],
    [reply(503, 'ServiceUnavailable'), 'unavailable', true, 503],
    [() => Response.json({}), 'unavailable', true, 200],
    [() => Response.json({ MessageId: 7 }), 'unavailable', true, 200],
    [() => new Response('not json'), 'unavailable', true, 200],
    [() => Response.json(null), 'unavailable', true, 200],
  ] as const)(
    'maps response %# to %s',
    async (respond, code, retryable, status) => {
      const { fetch, requests } = fakeFetch(respond);
      const error: unknown = await provider(fetch)
        .send(mail())
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(MailSendError);
      expect(error).toMatchObject({ code, retryable, status });
      expect(error).not.toHaveProperty('cause');
      expect(requests).toHaveLength(1); // no retry
    },
  );

  test.each([
    ['a network error', new TypeError('fetch failed')],
    [
      'a timeout',
      Object.assign(new Error('timed out'), { name: 'TimeoutError' }),
    ],
    [
      'a blocked address',
      new GuardError(
        'blocked: address is not public',
        'blocked_address',
        { origin: undefined, hop: 0 },
        undefined,
      ),
    ],
  ])(
    '%s from fetch is unavailable and retryable, with no status',
    async (_name, thrown) => {
      const { fetch, requests } = fakeFetch(() => Promise.reject(thrown));
      const error: unknown = await provider(fetch)
        .send(mail())
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(MailSendError);
      expect(error).toMatchObject({ code: 'unavailable', retryable: true });
      expect(error).not.toHaveProperty('status');
      expect(error).not.toHaveProperty('cause');
      expect(requests).toHaveLength(1);
    },
  );

  test('a region or prefix that could change the URL or names is a config error', () => {
    const { deps } = testDeps();
    for (const [bad, variable] of [
      [{ region: 'us-east-1.evil.test/' }, 'TACTUS_SES_REGION'],
      [{ namePrefix: 'Has Space' }, 'TACTUS_SES_NAME_PREFIX'],
      [{ namePrefix: 'p'.repeat(21) }, 'TACTUS_SES_NAME_PREFIX'],
    ] as const) {
      expect(() =>
        createSesMailProvider({ ...sesConfig, ...bad }, deps),
      ).toThrow(
        expect.objectContaining({
          name: 'MailConfigError',
          details: { variable },
        }) as Error,
      );
    }
  });
});

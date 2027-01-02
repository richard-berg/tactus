// Amazon SES v2 SendEmail with the raw message, signed with SigV4 (ADR-012). The request goes
// through `deps.fetch`: the guarded client in production (W1).
import { AwsV4Signer } from 'aws4fetch';
import { checkStagingRecipients } from './staging.ts';
import { checkSesConfig, type SesConfig } from './config.ts';
import { createProvider, type Built, type Delivered } from './provider.ts';
import {
  MailSendError,
  type MailDeps,
  type MailErrorCode,
  type MailOrigin,
  type MailProvider,
  type OutboundMail,
} from './types.ts';

/**
 * The tenant and configuration set of a message. OpenTofu creates them under the same names (#155).
 * With a `namePrefix` of at most 20 characters, every name is at most 64.
 */
export function sesNames(
  namePrefix: string,
  origin: MailOrigin,
): { tenantName?: string; configurationSetName: string } {
  if (origin.kind === 'platform') {
    return { configurationSetName: `${namePrefix}-platform-tx` };
  }
  const tenantName = `${namePrefix}-org-${origin.orgId.toLowerCase()}`;
  return { tenantName, configurationSetName: `${tenantName}-tx` };
}

/** From the status and error type only: the body can quote the message. */
function errorCode(status: number, type: string): MailErrorCode {
  if (
    type === 'SendingPausedException' ||
    type === 'AccountSuspendedException'
  ) {
    return 'unavailable';
  }
  if (
    status === 429 ||
    type === 'TooManyRequestsException' ||
    type === 'ThrottlingException' || // a 400, from AWS's common errors
    type === 'LimitExceededException'
  ) {
    return 'throttled';
  }
  if (status === 401 || status === 403) return 'auth_failed';
  if (status === 404) return 'config';
  if (status === 408 || status >= 500) return 'unavailable';
  return 'rejected';
}

/** `namespace#Name:http://…` is `Name`. */
const errorType = (header: string | null) =>
  header?.split(':')[0]?.split('#').at(-1) ?? '';

async function messageId(response: Response): Promise<string> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  if (typeof body === 'object' && body !== null && 'MessageId' in body) {
    const { MessageId } = body;
    if (typeof MessageId === 'string' && MessageId !== '') return MessageId;
  }
  throw new MailSendError('unavailable', response.status);
}

export function createSesMailProvider(
  config: SesConfig,
  deps: MailDeps,
): MailProvider & { readonly kind: 'ses' } {
  const { region, accessKeyId, secretAccessKey, namePrefix, ...rest } =
    checkSesConfig(config);
  const url = `https://email.${region}.amazonaws.com/v2/email/outbound-emails`;

  async function deliver(mail: OutboundMail, built: Built): Promise<Delivered> {
    const { tenantName, configurationSetName } = sesNames(
      namePrefix,
      mail.origin,
    );
    const tags = {
      ...mail.tags,
      origin: mail.origin.kind,
      stream: mail.stream,
    };
    const addresses = (list: OutboundMail['cc']) =>
      (list ?? []).map((entry) => entry.address);
    const body = JSON.stringify({
      Content: { Raw: { Data: Buffer.from(built.raw).toString('base64') } },
      Destination: {
        ToAddresses: addresses(mail.to),
        CcAddresses: addresses(mail.cc),
        BccAddresses: addresses(mail.bcc),
      },
      FromEmailAddress: mail.from.address,
      EmailTags: Object.entries(tags).map(([Name, Value]) => ({ Name, Value })),
      ...(tenantName === undefined ? {} : { TenantName: tenantName }),
      ConfigurationSetName: configurationSetName,
    });
    const signed = await new AwsV4Signer({
      method: 'POST',
      url,
      headers: { 'content-type': 'application/json' },
      body,
      accessKeyId,
      secretAccessKey,
      service: 'ses',
      region,
      // YYYYMMDDTHHMMSSZ
      datetime: deps.clock
        .now()
        .toString({ smallestUnit: 'second' })
        .replace(/[-:]/g, ''),
    }).sign();

    if (rest.stagingPolicyFile !== undefined)
      await checkStagingRecipients(rest.stagingPolicyFile, mail);
    // A network error, a timeout, or a blocked address throws, which is `unavailable`.
    const response = await deps.fetch(
      new Request(url, {
        method: 'POST',
        headers: signed.headers,
        body,
        redirect: 'error',
      }),
    );
    if (response.ok) return { id: await messageId(response) };
    response.body?.cancel().catch(() => {});
    const type = errorType(response.headers.get('x-amzn-errortype'));
    throw new MailSendError(errorCode(response.status, type), response.status);
  }

  return createProvider({
    kind: 'ses',
    allowedFromDomains: rest.allowedFromDomains,
    logger: deps.logger,
    deliver,
  });
}

# @tactus/mail

The one interface for sending email, with SES and SMTP transports and a recording double ([ADR-012](../../docs/technical-design.md#adr-012-email-amazon-ses-with-per-tenant-isolation-from-day-1)). Server-only. Callers never touch a vendor SDK.

Templates are #67's, and delivery jobs and retries are #68's.

## Usage

The composition root configures the transport once and gives each caller its wrapper.

```ts
import { createMailProvider, createOrgMailer, parseMailConfig, platformOnly } from '@tactus/mail';

const mail = createMailProvider(parseMailConfig(process.env), {
  clock, // the composition root's, never a request's time-travel clock
  logger,
  fetch: (request) => guardedClient.fetch(request), // @tactus/http-guard
});

const authMail = platformOnly(mail);
const orgMail = createOrgMailer({ provider: mail, logger });

// Inside the delivery command
const outcome = await orgMail.send(tx, {
  orgId, origin: 'notification', originId: notificationId,
  idempotencyKey: deliveryId, replay: null,
}, {
  origin: { kind: 'org', orgId },
  stream: 'transactional',
  from: { address: 'notify@choir.example.test', name: 'Choir via Tactus' },
  to: [{ address: 'member@example.test' }],
  subject: 'Rehearsal moved',
  text: 'The rehearsal is at seven.',
});
mail.close?.(); // SMTP holds pooled connections
```

The guarded client needs a timeout, which is the only one SES sends have.

## Evaluation gate

Pass `OrgMailer` to org senders and only the `platformOnly()` wrapper to authentication. The gate checks the message origin, command tenant and transaction clock, then reads the org status under a shared lock. A concurrent go-live waits for the command.

The gate trims and lowercases addresses for exact matches, preserving plus tags. It de-duplicates across To, Cc and Bcc in that order. Evaluation orgs send only to their allowlist. Live orgs pass every recipient to the transport. The [staging policy](#staging-delivery) still applies. Unknown statuses and replays capture everyone. Filtered messages may contain only Cc or Bcc recipients. A blind copy stays blind.

The result contains `sentTo`, `capturedTo`, `capturedMailId` and the transport result `send`. Pass `replay: { asOf }` for a replay and use a stable opaque delivery ID for retries. The gate stores the captured subset before sending. On error, abort the command or roll back to a savepoint taken before the gate call so the capture rolls back too. A repeated key reuses the capture ID within that org. The key does not deduplicate transport sends.

Org admins can inspect the current outbox even when viewing a past instant. Treat captured addresses, headers and bodies as personal data. Show HTML only as escaped source. Never put sensitive fields in a message.

## Staging delivery

With `TACTUS_ENV=staging`, configure `TACTUS_STAGING_MAIL_POLICY_FILE` for every process that sends mail, including the API, worker and test CLI. The hosted `tactus-staging` SES prefix also requires this policy and cannot use implicit local defaults. Supply an absolute path to an operator-controlled, read-only UTF-8 JSON file. For example, a synthetic sandbox policy might contain

```json
{
  "recipients": ["reviewer@example.test"],
  "sandbox": ["reviewer@example.test", "other@example.test"]
}
```

`recipients` is the staging allowlist. `sandbox` lists verified recipients while provider restrictions apply. Only after the operator verifies that the provider is outside its sandbox may they set `"sandbox": "disabled"`. The staging list remains mandatory. Both lists use the same exact mailbox normalization as evaluation. An empty list permits nobody.

The SMTP and SES transports read a fresh snapshot immediately before each provider handoff, including retries, login codes and live org mail. Every To, Cc and Bcc remaining after any org filtering must pass both checks. A denied address rejects the entire remaining envelope with `rejected`. A missing path fails configuration. An unreadable file, missing field or invalid entry blocks delivery with `config`. Neither error includes the path, addresses or file contents.

Keep addresses private as personal data. Never store the file in source, images, plan summaries or logs. Update it atomically on every active instance. Revocation affects the next read and cannot recall an in-flight handoff. Verify the read-only mount and propagation separately before activating staging mail. Org administrators cannot grant staging access.

## Messages

`MailProvider.send(mail: OutboundMail): Promise<SendResult>`. `origin` is `{ kind: 'org', orgId }` or `{ kind: 'platform', purpose: 'auth' }`. `OutboundMailSchema` checks every message before any I/O; a failure is `invalid_message`:

- Each address must use ASCII characters and contain at most 254 characters. Internationalized email addresses are unsupported. Display names can use Unicode. Supply plain text for names and subjects. The transport encodes it for delivery.
- `to` has at least one address, `to`, `cc`, and `bcc` together at most 50, and `replyTo` at most 5.
- No CR, LF, or NUL in a name, the subject, a header value, or a tag.
- `from` is in an allowed domain or a subdomain of one, ignoring case.
- `subject` is at most 998 characters. `text` is required and not empty. `text` and `html` together are at most 1 MiB of UTF-8.
- `headers` holds only `List-Unsubscribe`, `List-Unsubscribe-Post`, `Auto-Submitted`, `In-Reply-To`, and `References`.
- At most 10 `tags`, keys and values matching `/^[A-Za-z0-9_-]{1,64}$/`.
- `orgId` is a UUID. Unknown properties, such as attachments, are refused.

`buildMime(mail, { messageIdDomain })` builds the one RFC 5322 message both transports send, with a `Message-ID` of `<uuid@from-domain>` and no Bcc header. It can't read a file or fetch a URL.

Providers don't retry. Retry when `error.retryable`. A retried send can deliver twice, if the server took the message and the reply was lost.

## SES

SES v2 `SendEmail` with the raw message, signed with SigV4 and sent through `deps.fetch`. The key is static and limited to `ses:SendEmail`. Bcc goes in `Destination`, and `tags` go as `EmailTags` with `origin` and `stream`, which a caller's tags can't replace. SMTP has nowhere to put `tags`, so it drops them.

`sesNames(namePrefix, origin)` names the tenant and configuration set. OpenTofu creates them (#155):

| Origin | `TenantName` | `ConfigurationSetName` |
| --- | --- | --- |
| `org` | `<prefix>-org-<orgId>` | `<prefix>-org-<orgId>-tx` |
| `platform` | none | `<prefix>-platform-tx` |

Errors come from the status and `x-amzn-ErrorType` only, never the body:

| SES response | `code` | `retryable` |
| --- | --- | --- |
| `SendingPausedException`, `AccountSuspendedException` | `unavailable` | yes |
| 429, `TooManyRequestsException`, `ThrottlingException` (a 400), `LimitExceededException` | `throttled` | yes |
| 401, 403 | `auth_failed` | no |
| 404 (unknown tenant or configuration set) | `config` | no |
| 408, 5xx, a network error, a timeout, a blocked address, or a 2xx without a `MessageId` | `unavailable` | yes |
| Anything else, such as 400 `MessageRejected` | `rejected` | no |

### One-click unsubscribe

The [wire helpers](src/one-click.ts) render the two [RFC 8058](https://www.rfc-editor.org/rfc/rfc8058.html) headers for an issued HTTPS link and validate the single form field in either supported POST encoding. The handler still has to verify the opaque link, bind its scope, write the opt-out idempotently and enforce it at delivery. Both headers must also be covered by the sender’s DKIM signature.

### Offline SES feedback correlation

[The correlator](src/ses-feedback.ts) consumes the inner [SES configuration-set event](https://docs.aws.amazon.com/ses/latest/dg/event-publishing-retrieving-sns-contents.html) after ingress authenticates the SNS notification. Look up the accepted delivery within the authenticated account and Region. Use the provider message ID from the send response and the complete envelope. The tenant configuration set comes from the same naming function used for sending.

A new hard bounce can propose a suppression for each affected recipient in the matched envelope. For spam complaints, the correlator requires a single-recipient send because providers can report several possible recipients. Route ambiguous and unmatched feedback for private investigation. A transient failure, provider-side suppression notice, scoped unsubscribe or non-abuse complaint type creates no new global suppression. The returned address and provider feedback ID are private and must stay out of events, jobs and diagnostics. Only fixed statuses can be logged.

The [readiness drill](../../docs/ses-readiness.md) exercises both feedback types and transport refusal with synthetic receipts. Authenticated ingress, durable receipt and suppression writes, idempotent processing and live rechecks remain integration work.

## SMTP

The self-host default. `security` is `tls`, `starttls` (which requires STARTTLS), or `none` (plaintext, even if the server offers STARTTLS; needs `allowInsecure`, for Mailpit or a local relay). TLS is 1.2 or later with a verified certificate; add a private CA with Node's `NODE_EXTRA_CA_CERTS`. Connection, greeting, and socket timeouts are 10 seconds. `providerMessageId` is our `Message-ID`.

| Failure | `code` | `retryable` |
| --- | --- | --- |
| 421, 450, 451, 452 | `throttled` | yes |
| Other 4xx | `unavailable` | yes |
| 530, 534, 535, 538 | `auth_failed` | no |
| Other 5xx, or a message nodemailer refuses to send | `rejected` | no |
| Connection error, TLS failure, timeout, or a closed provider | `unavailable` | yes |

If the server refuses some recipients and accepts others, the send **succeeds**: it was delivered to the accepted ones, and retrying would send them a second copy. The log record then has `refused`, their count. Send one recipient per message when each outcome matters.

## Errors and logs

`MailSendError` (an `AppError`) holds `code`, `retryable`, and `status` (the HTTP status or SMTP reply code, if any), with a fixed message. It has **no `cause`**, because the underlying error can quote the message. `MailConfigError` says `invalid mail configuration` and names the variable in `details.variable`, never its value.

Each send logs one record: `info` `mail sent` with `provider`, `origin`, `orgId`, `stream`, `recipients` (a count), `refused` (a count, only if some were), and `providerMessageId`; or `warn` `mail send failed` with `provider`, `origin`, `orgId`, `code`, `retryable`, and `status`. Never an address, name, subject, body, header, tag, or remote text ([invariant 10](../../docs/domain-model.md#invariants-each-one-gets-a-test)).

## Environment variables

| Variable | Notes |
| --- | --- |
| `TACTUS_ENV` | `local` (default), `production`, `staging` or `preview`. Previews refuse network providers. |
| `TACTUS_STAGING_MAIL_POLICY_FILE` | Absolute path required for staging delivery only. See [staging delivery](#staging-delivery). |
| `TACTUS_MAIL_PROVIDER` | Required. Use `ses` or `smtp` for delivery. Only the API accepts `dev` for [preview capture](../../apps/api/README.md#preview-mail-inactive) with explicit `TACTUS_ENV=preview`. |
| `TACTUS_MAIL_FROM_DOMAINS` | Comma-separated domains; required |
| `TACTUS_SES_REGION` | Such as `us-east-1`; required for `ses` |
| `TACTUS_SES_ACCESS_KEY_ID`, `TACTUS_SES_SECRET_ACCESS_KEY` | Required for `ses` |
| `TACTUS_SES_NAME_PREFIX` | Such as `tactus-production`, `/^[a-z0-9-]{1,20}$/`; required for `ses` |
| `TACTUS_SMTP_HOST`, `TACTUS_SMTP_PORT`, `TACTUS_SMTP_SECURITY` | Required for `smtp` |
| `TACTUS_SMTP_USER`, `TACTUS_SMTP_PASSWORD` | Both or neither |
| `TACTUS_SMTP_ALLOW_INSECURE` | `true` or `false`; `true` is required for `none` |

The preview transport uses the same envelope validation, sender restrictions and MIME builder. It logs a fixed error on a synthetic-data refusal. The generic factory rejects `dev`, so neither the worker nor the delivery test CLI can create this transport or fall back to network delivery.

## Testing

`@tactus/mail/testing` is for tests only:

- `createRecordingMailProvider({ fail?, allowedFromDomains? })` validates and builds messages as the real providers do, and records them in `sent` (`{ mail, raw, result }`). Without `allowedFromDomains`, any `from` domain passes. With `fail`, every valid send throws it.
- `decodeMime(raw)` returns `{ headers, text, html }` as a mailbox would show them, with header names in lowercase, so a canary is found through any transport encoding.

Its decoder, `postal-mime`, is a development dependency.

## Operator check

Once the SES identities and key exist (#77, #155), send one real message and read its headers in the mailbox:

```sh
pnpm --filter @tactus/mail send-test --to you@example.com --from notify@mail.your-domain.example
```

It reads the variables above, sends a plain-text `platform` message, and logs `providerMessageId` and `messageId`. `--from` defaults to `notify@` the first allowed domain.

import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import {
  FormattedMessage,
  FormattedNumber,
  type MessageDescriptor,
} from 'react-intl';
import { useOrg } from '../org/index.ts';
import { outbox } from './messages.ts';
import type { Capture, Summary } from './queries.ts';
import { MailTime } from './shared.tsx';

const replayReason: MessageDescriptor = outbox.replay;

function Reason({ mail }: { mail: Summary | Capture }) {
  const replay = mail.reason === 'replay';
  return (
    <span
      className={
        replay
          ? 'inline-block rounded-lg bg-accent/10 px-2 py-1 text-sm font-medium text-balance text-accent'
          : 'inline-block rounded-lg bg-surface px-2 py-1 text-sm font-medium'
      }
    >
      {replay && mail.asOf ? (
        <FormattedMessage
          {...replayReason}
          values={{ instant: <MailTime at={mail.asOf} /> }}
        />
      ) : (
        <FormattedMessage {...outbox.blocked} />
      )}
    </span>
  );
}

function Subject({ mail }: { mail: Summary | Capture }) {
  return mail.subject.trim() ? (
    <bdi data-i18n-exempt>{mail.subject}</bdi>
  ) : (
    <FormattedMessage {...outbox.noSubject} />
  );
}

const columns = [
  outbox.captured,
  outbox.origin,
  outbox.reason,
  outbox.subject,
  outbox.count,
];
function Cell({
  label,
  children,
}: {
  label: MessageDescriptor;
  children: ReactNode;
}) {
  return (
    <td className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 py-1 md:table-cell md:px-3 md:py-3">
      <span
        aria-hidden="true"
        className="text-sm font-medium text-muted md:hidden"
      >
        <FormattedMessage {...label} />
      </span>
      {children}
    </td>
  );
}

export function MailList({ items }: { items: Summary[] }) {
  const { slug: orgSlug } = useOrg();
  return (
    <table className="block w-full wrap-anywhere md:table md:table-fixed">
      <thead className="bg-surface text-start text-sm text-muted max-md:sr-only">
        <tr>
          {columns.map((label) => (
            <th
              key={label.id}
              scope="col"
              className="px-3 py-3 text-start font-semibold first:w-1/5 last:w-[15%] nth-2:w-[17%] nth-3:w-1/4"
            >
              <FormattedMessage {...label} />
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="block space-y-4 md:table-row-group md:space-y-0">
        {items.map((mail) => (
          <tr
            key={mail.id}
            className="block rounded-lg border border-line/25 p-4 align-middle md:table-row md:border-x-0 md:border-t-0"
          >
            <Cell label={outbox.captured}>
              <MailTime at={mail.capturedAt} />
            </Cell>
            <Cell label={outbox.origin}>
              <FormattedMessage {...outbox[mail.origin]} />
            </Cell>
            <Cell label={outbox.reason}>
              <Reason mail={mail} />
            </Cell>
            <Cell label={outbox.subject}>
              <Link
                to="/o/$orgSlug/admin/evaluation/outbox/$capturedMailId"
                params={{ orgSlug, capturedMailId: mail.id }}
                className="inline-flex min-h-(--tactus-min-target) min-w-(--tactus-min-target) items-center font-medium text-accent underline underline-offset-4"
              >
                <Subject mail={mail} />
              </Link>
            </Cell>
            <Cell label={outbox.count}>
              <FormattedNumber value={mail.recipientCount} />
            </Cell>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Addresses({ values }: { values: string[] }) {
  if (!values.length) return <FormattedMessage {...outbox.none} />;
  return (
    <ul>
      {values.map((value, index) => (
        <li key={index}>
          <bdi data-i18n-exempt>{value}</bdi>
        </li>
      ))}
    </ul>
  );
}

const bodyClass =
  'mt-3 rounded-lg border border-line/25 bg-surface p-4 text-sm wrap-anywhere whitespace-pre-wrap';

export function Message({ mail }: { mail: Capture }) {
  const headers = Object.entries(mail.headers);
  return (
    <article className="mt-6 max-w-4xl space-y-6 wrap-anywhere">
      <dl className="grid gap-x-5 gap-y-1 rounded-lg border border-line/25 bg-surface/50 p-5 sm:grid-cols-[1fr_3fr] sm:gap-y-4 [&>dt]:font-semibold [&>dd]:max-sm:mb-3">
        <dt>
          <FormattedMessage {...outbox.from} />
        </dt>
        <dd>
          <bdi data-i18n-exempt>{mail.fromHeader}</bdi>
        </dd>
        <dt>
          <FormattedMessage {...outbox.reply} />
        </dt>
        <dd>
          <Addresses values={mail.replyTo} />
        </dd>
        <dt>
          <FormattedMessage {...outbox.recipients} />
        </dt>
        <dd>
          <Addresses values={mail.intendedRecipients} />
        </dd>
        <dt>
          <FormattedMessage {...outbox.subject} />
        </dt>
        <dd>
          <Subject mail={mail} />
        </dd>
        <dt>
          <FormattedMessage {...outbox.captured} />
        </dt>
        <dd>
          <MailTime at={mail.capturedAt} />
        </dd>
        <dt>
          <FormattedMessage {...outbox.reason} />
        </dt>
        <dd>
          <Reason mail={mail} />
        </dd>
        <dt>
          <FormattedMessage {...outbox.origin} />
        </dt>
        <dd>
          <FormattedMessage {...outbox[mail.origin]} />
        </dd>
        <dt>
          <FormattedMessage {...outbox.originId} />
        </dt>
        <dd>
          {mail.originId ? (
            <bdi data-i18n-exempt>{mail.originId}</bdi>
          ) : (
            <FormattedMessage {...outbox.none} />
          )}
        </dd>
        <dt>
          <FormattedMessage {...outbox.headers} />
        </dt>
        <dd>
          {headers.length ? (
            <dl data-i18n-exempt>
              {headers.map(([key, value]) => (
                <div className="flex flex-wrap gap-x-3" key={key}>
                  <dt className="font-mono text-sm">{key}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <FormattedMessage {...outbox.none} />
          )}
        </dd>
      </dl>
      <section>
        <h2 className="text-lg font-semibold">
          <FormattedMessage {...outbox.text} />
        </h2>
        <p className="text-sm text-muted">
          <FormattedMessage {...outbox.notice} />
        </p>
        <pre data-i18n-exempt className={bodyClass}>
          {mail.textBody}
        </pre>
      </section>
      {mail.htmlBody !== null && (
        <details>
          <summary className="min-h-(--tactus-min-target) cursor-pointer py-2 font-semibold text-accent">
            <FormattedMessage {...outbox.source} />
          </summary>
          <pre data-i18n-exempt className={bodyClass}>
            {mail.htmlBody}
          </pre>
        </details>
      )}
    </article>
  );
}

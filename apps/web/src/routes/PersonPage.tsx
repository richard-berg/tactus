import { Temporal } from '@tactus/clock';
import { Phone } from '@tactus/domain/phone';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { FormattedMessage, useIntl, type MessageDescriptor } from 'react-intl';
import { z } from 'zod';
import { useApi } from '../app/context.ts';
import { formatInstant } from '../format/index.ts';
import { useCan, useOrg } from '../org/index.ts';
import { people } from '../people/messages.ts';
import { Avatar, Chip, Summary } from '../people/ProfileSummary.tsx';
import { personQuery, type Profile } from '../people/queries.ts';
import { schedule } from '../schedule/messages.ts';
import { rosters } from '../rosters/messages.ts';
import { PageHeading } from '../shell/PageHeading.tsx';
import { PageError } from '../shell/Shell.tsx';
import { NotFoundPage } from './NotFoundPage.tsx';

function Panel({
  title,
  children,
}: {
  title: MessageDescriptor;
  children: ReactNode;
}) {
  return (
    <section className="min-w-0 border-t border-line/25 py-5">
      <h2 className="mb-3 text-lg font-semibold">
        <FormattedMessage {...title} />
      </h2>
      {children}
    </section>
  );
}

function Contact({ contact }: { contact: NonNullable<Profile['personal']> }) {
  const intl = useIntl();
  const { email, phone, birthday, address } = contact;
  const number = Phone.safeParse(phone);
  const link =
    'inline-flex min-h-(--tactus-min-target) items-center text-accent underline underline-offset-4';
  return (
    <Panel title={people.contact}>
      <div className="flex flex-col items-start gap-1">
        {email &&
          (z.email().safeParse(email).success ? (
            <a className={link} href={'mailto:' + email}>
              <FormattedMessage {...people.email} values={{ value: email }} />
            </a>
          ) : (
            <p>
              <FormattedMessage {...people.email} values={{ value: email }} />
            </p>
          ))}
        {phone &&
          (number.success ? (
            <a
              className={link}
              href={'tel:' + number.data.replace(/[^+0-9]/g, '')}
            >
              <FormattedMessage {...people.phone} values={{ value: phone }} />
            </a>
          ) : (
            <p>
              <FormattedMessage {...people.phone} values={{ value: phone }} />
            </p>
          ))}
        {address && (
          <p className="my-2 whitespace-pre-line">
            <FormattedMessage
              {...people.address}
              values={{
                value:
                  '\n' +
                  [
                    ...address.lines,
                    [address.locality, address.region, address.postalCode]
                      .filter(Boolean)
                      .join(' '),
                    address.country,
                  ]
                    .filter(Boolean)
                    .join('\n'),
              }}
            />
          </p>
        )}
        {birthday && (
          <p>
            <FormattedMessage
              {...people.birthday}
              values={{
                date: Temporal.PlainDate.from(birthday).toLocaleString(
                  intl.locale,
                  { month: 'long', day: 'numeric' },
                ),
              }}
            />
          </p>
        )}
        {!email && !phone && !address && !birthday && (
          <FormattedMessage {...people.noContact} />
        )}
      </div>
    </Panel>
  );
}

function Memberships({
  items,
  empty,
}: {
  items: Profile['groups'];
  empty: MessageDescriptor;
}) {
  const { locale } = useIntl();
  const { timeZone } = useOrg();
  return items.length === 0 ? (
    <FormattedMessage {...empty} />
  ) : (
    <ul className="space-y-3">
      {items.map((m) => (
        <li key={m.id}>
          <bdi data-i18n-exempt>{m.name}</bdi>
          <p className="text-sm text-muted">
            <FormattedMessage
              {...people.since}
              values={{
                date: formatInstant(Temporal.Instant.from(m.from), {
                  locale,
                  timeZone,
                  style: 'date',
                }),
              }}
            />
          </p>
        </li>
      ))}
    </ul>
  );
}

function History({ items }: { items: Profile['sectionHistory'] }) {
  const { locale } = useIntl();
  const { timeZone } = useOrg();
  const month = (value: string) =>
    Temporal.Instant.from(value).toLocaleString(locale, {
      month: 'long',
      year: 'numeric',
      timeZone,
    });
  return items.length === 0 ? (
    <FormattedMessage {...people.noHistory} />
  ) : (
    <ol className="space-y-3">
      {items.map(({ section, from, to }) => (
        <li
          key={section.sectionId + from}
          className="flex flex-wrap items-center gap-2"
        >
          <Chip section={section} />
          <span className="text-sm text-muted">
            {to ? (
              <FormattedMessage
                {...people.period}
                values={{
                  from: month(from),
                  to: month(
                    Temporal.Instant.from(to)
                      .subtract({ microseconds: 1 })
                      .toString(),
                  ),
                }}
              />
            ) : (
              <FormattedMessage
                {...people.open}
                values={{ from: month(from) }}
              />
            )}
          </span>
        </li>
      ))}
    </ol>
  );
}

export function PersonPage() {
  const { orgPersonId } = useParams({
    from: '/signedIn/o/$orgSlug/pages/people/$orgPersonId',
  });
  const org = useOrg();
  const admin = useCan('admin:read');
  const roster = useCan('rosters:read');
  const { data, error } = useQuery(
    personQuery(useApi(), org.id, orgPersonId, admin, roster),
  );
  if (error) return <PageError error={error} />;
  if (data === null) return <NotFoundPage />;
  if (!data)
    return (
      <p role="status">
        <FormattedMessage {...people.loadingProfile} />
      </p>
    );
  return (
    <>
      <Link
        to="/o/$orgSlug/people"
        params={{ orgSlug: org.slug }}
        className="inline-flex min-h-(--tactus-min-target) items-center gap-2 font-medium text-accent hover:underline"
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 20 20"
          className="size-5 rtl:rotate-180"
        >
          <path
            d="M17 10H3m6-6-6 6 6 6"
            stroke="currentColor"
            strokeWidth="2"
            fill="none"
          />
        </svg>
        <FormattedMessage {...people.title} />
      </Link>
      <div className="my-5 flex flex-col items-center rounded-lg bg-surface px-4 py-6 text-center">
        <Avatar name={data.displayName} />
        <div className="mt-3">
          <PageHeading org={org.name} displayName={data.displayName} />
        </div>
        <Summary person={data} />
        {data.bio && (
          <p className="mt-4 max-w-prose whitespace-pre-line" data-i18n-exempt>
            {data.bio}
          </p>
        )}
      </div>
      <div className="grid gap-x-10 md:grid-cols-2">
        {admin && data.personal && <Contact contact={data.personal} />}
        <Panel title={people.history}>
          <History items={data.sectionHistory} />
        </Panel>
        {roster && (
          <Panel title={schedule.productions}>
            {data.productions.length ? (
              <ul>
                {data.productions.map(({ productionId, name }) => (
                  <li key={productionId}>
                    <Link
                      to="/o/$orgSlug/productions/$productionId"
                      params={{ orgSlug: org.slug, productionId }}
                      className="inline-flex min-h-(--tactus-min-target) items-center text-accent underline underline-offset-4"
                    >
                      <bdi data-i18n-exempt>{name}</bdi>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <FormattedMessage {...rosters.noProductions} />
            )}
          </Panel>
        )}
        <Panel title={people.groups}>
          <Memberships items={data.groups} empty={people.noGroups} />
        </Panel>
        <Panel title={people.positions}>
          <Memberships items={data.positions} empty={people.noPositions} />
        </Panel>
      </div>
    </>
  );
}

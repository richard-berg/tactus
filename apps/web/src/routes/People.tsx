import { useInfiniteQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { FormattedMessage, useIntl } from 'react-intl';
import { useApi } from '../app/context.ts';
import { useOrg, useCan } from '../org/index.ts';
import { people } from '../people/messages.ts';
import { Avatar, Summary } from '../people/ProfileSummary.tsx';
import {
  orderedSections,
  sectionFilter,
  visiblePeople,
} from '../people/directory.ts';
import { peopleQuery } from '../people/queries.ts';
import { PageHeading } from '../shell/PageHeading.tsx';
import { PageError } from '../shell/Shell.tsx';

const control =
  'mt-1 block min-h-(--tactus-min-target) w-full rounded-md border border-line bg-bg px-3 py-2 font-normal';

export function People() {
  const org = useOrg();
  const intl = useIntl();
  const [search, setSearch] = useState('');
  const [section, setSection] = useState('');
  const [show, setShow] = useState('current');
  const { data, error, hasNextPage, isFetching, fetchNextPage } =
    useInfiniteQuery(peopleQuery(useApi(), org.id, useCan('admin:read')));
  useEffect(() => {
    if (hasNextPage && !isFetching && !error) void fetchNextPage();
  }, [hasNextPage, isFetching, error, fetchNextPage]);
  if (error) return <PageError error={error} />;
  const all = data?.pages.flatMap((page) => page.items) ?? [];
  const options = orderedSections(data?.pages[0]?.sectionOptions ?? []);
  const names = new Map(options.map((s) => [s.sectionId, s.name]));
  const chosen = sectionFilter(options, section);
  const loading = !data || hasNextPage;
  const items = loading
    ? []
    : visiblePeople(all, intl.locale, search, show === 'everyone', chosen);

  return (
    <>
      <div className="flex flex-wrap items-baseline gap-x-4">
        <PageHeading org={org.name} />
        <p role="status" aria-live="polite" className="text-muted">
          {loading ? (
            <FormattedMessage
              {...people.loading}
              values={{ loaded: all.length }}
            />
          ) : (
            <FormattedMessage
              {...people.count}
              values={{ count: items.length }}
            />
          )}
        </p>
      </div>
      <div className="my-6 grid gap-4 text-sm font-medium xl:grid-cols-[1.3fr_1fr_1fr]">
        <label className="min-w-0">
          <FormattedMessage {...people.search} />
          <input
            type="search"
            value={search}
            className={control}
            onChange={(e) => {
              setSearch(e.target.value);
            }}
          />
        </label>
        <label className="min-w-0">
          <FormattedMessage {...people.section} />
          <select
            value={section}
            className={control}
            onChange={(e) => {
              setSection(e.target.value);
            }}
          >
            <option value="">{intl.formatMessage(people.all)}</option>
            {options.map((s) => (
              <option key={s.sectionId} value={s.sectionId} data-i18n-exempt>
                {s.parentSectionId
                  ? intl.formatMessage(people.child, {
                      parent: names.get(s.parentSectionId),
                      child: s.abbreviation ?? s.name,
                    })
                  : s.name}
              </option>
            ))}
          </select>
        </label>
        <label className="min-w-0">
          <FormattedMessage {...people.show} />
          <select
            value={show}
            className={control}
            onChange={(e) => {
              setShow(e.target.value);
            }}
          >
            <option value="current">
              {intl.formatMessage(people.current)}
            </option>
            <option value="everyone">
              {intl.formatMessage(people.everyone)}
            </option>
          </select>
        </label>
      </div>
      {!loading && !items.length && (
        <p>
          <FormattedMessage {...people.empty} />
        </p>
      )}
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,10rem),1fr))] sm:grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))] gap-4">
        {items.map((person) => (
          <li key={person.id}>
            <Link
              to="/o/$orgSlug/people/$orgPersonId"
              params={{ orgSlug: org.slug, orgPersonId: person.id }}
              className="flex h-full min-h-(--tactus-min-target) flex-col items-center rounded-lg border border-line/25 bg-surface/60 px-3 py-6 text-center hover:border-accent hover:bg-accent/5"
            >
              <Avatar name={person.displayName} />
              <bdi className="mt-3 text-lg font-semibold" data-i18n-exempt>
                {person.displayName}
              </bdi>
              <Summary person={person} />
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

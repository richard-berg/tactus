import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import {
  Link,
  useNavigate,
  useParams,
  useSearch,
} from '@tanstack/react-router';
import { FormattedMessage, useIntl } from 'react-intl';
import { useApi } from '../app/context.ts';
import { Button } from '../components/ui/button.tsx';
import { MailList, Message } from '../evaluation/Mail.tsx';
import { outbox } from '../evaluation/messages.ts';
import {
  captureQuery,
  origins,
  outboxQuery,
  outboxSearch,
} from '../evaluation/queries.ts';
import { Replay } from '../evaluation/Replay.tsx';
import { Failure, fieldClass, Loading } from '../evaluation/shared.tsx';
import { useCan, useOrg } from '../org/index.ts';
import { PageHeading } from '../shell/PageHeading.tsx';
import { useReadOnly } from '../time-travel/index.ts';
import { NotFoundPage } from './NotFoundPage.tsx';

export function Outbox() {
  const org = useOrg();
  const intl = useIntl();
  const canReplay = useCan('admin:write');
  const traveling = useReadOnly();
  const filters = outboxSearch(
    useSearch({ from: '/signedIn/o/$orgSlug/pages/admin/evaluation/outbox' }),
  );
  const navigate = useNavigate();
  const list = useInfiniteQuery(outboxQuery(useApi(), org.id, filters));
  const items = list.data?.pages.flatMap((page) => page.items);
  const filtered = filters.reason || filters.originId || filters.origin;
  const destination = {
    to: '/o/$orgSlug/admin/evaluation/outbox',
    params: { orgSlug: org.slug },
  } as const;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PageHeading org={org.name} />
        {canReplay && <Replay />}
      </div>
      <p className="text-muted">
        <FormattedMessage {...outbox.hint} />
      </p>
      {traveling && (
        <p className="rounded-lg bg-surface px-4 py-3">
          <FormattedMessage {...outbox.travel} />
        </p>
      )}
      <div className="flex flex-wrap items-end gap-4">
        <label className="min-w-0 text-sm font-medium">
          <FormattedMessage {...outbox.origin} />
          <select
            value={filters.origin ?? ''}
            className={fieldClass}
            onChange={(event) => {
              void navigate({
                ...destination,
                search: outboxSearch({
                  ...filters,
                  origin: event.target.value,
                }),
              });
            }}
          >
            <option value="">{intl.formatMessage(outbox.all)}</option>
            {origins.map((origin) => (
              <option key={origin} value={origin}>
                {intl.formatMessage(outbox[origin])}
              </option>
            ))}
          </select>
        </label>
        {filters.reason && (
          <p className="py-2 font-medium">
            <FormattedMessage
              {...(filters.reason === 'replay'
                ? outbox.replays
                : outbox.blocked)}
            />
          </p>
        )}
        {filters.originId && (
          <div className="text-sm text-muted">
            <FormattedMessage {...outbox.originId} />
            <p className="py-2" data-i18n-exempt>
              {filters.originId}
            </p>
          </div>
        )}
        {filtered && (
          <Button asChild variant="link">
            <Link {...destination} search={{}}>
              <FormattedMessage {...outbox.clear} />
            </Link>
          </Button>
        )}
      </div>
      {list.error ? (
        <Failure error={list.error} />
      ) : !items ? (
        <Loading />
      ) : items.length ? (
        <>
          <MailList items={items} />
          {list.hasNextPage && (
            <Button
              disabled={list.isFetching}
              variant="outline"
              onClick={() => void list.fetchNextPage()}
            >
              <FormattedMessage
                {...(list.isFetchingNextPage ? outbox.loading : outbox.more)}
              />
            </Button>
          )}
        </>
      ) : (
        <p
          role="status"
          className="rounded-lg border border-line/25 bg-surface/50 p-6"
        >
          <FormattedMessage
            {...(filtered
              ? outbox.filtered
              : org.status === 'live'
                ? outbox.live
                : outbox.empty)}
          />
        </p>
      )}
    </div>
  );
}

export function CapturedMessage() {
  const org = useOrg();
  const { capturedMailId } = useParams({
    from: '/signedIn/o/$orgSlug/pages/admin/evaluation/outbox/$capturedMailId',
  });
  const { data, error } = useQuery(
    captureQuery(useApi(), org.id, capturedMailId),
  );
  if (error) return <Failure error={error} />;
  if (data === null) return <NotFoundPage />;
  if (!data) return <Loading />;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PageHeading org={org.name} />
        <Button asChild variant="link">
          <Link
            to="/o/$orgSlug/admin/evaluation/outbox"
            params={{ orgSlug: org.slug }}
          >
            <FormattedMessage {...outbox.back} />
          </Link>
        </Button>
      </div>
      <Message mail={data} />
    </>
  );
}

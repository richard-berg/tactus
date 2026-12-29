import { importIdentityKey } from '@tactus/domain/import-wizard';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { FormattedMessage } from 'react-intl';
import { Button } from '../../../components/ui/button.tsx';
import { CommandButton } from '../../../time-travel/index.ts';
import { inputClass, Loading } from '../Frame.tsx';
import type { ReviewCluster, ReviewItem } from '../queries.ts';
import { Data, useEditor } from './ReviewCard.tsx';
import { r } from './messages.ts';
import { matchingClusters, separator, type linkTarget } from './model.ts';

const pageSize = 5;

function Match({
  itemId,
  person,
  selected,
  disabled,
}: {
  itemId: string;
  person: ReviewCluster;
  selected: boolean;
  disabled: boolean;
}) {
  const { submit } = useEditor();
  const { clusterKey, clusterRevision, displayName, context, emails } = person;
  return (
    <CommandButton
      size="sm"
      className="w-full flex-col items-start gap-1 py-2 text-start aria-disabled:cursor-default"
      variant={selected ? 'default' : 'outline'}
      aria-pressed={selected}
      aria-disabled={disabled}
      onClick={() => {
        if (disabled) return;
        submit([
          {
            reviewItemId: itemId,
            value: {
              kind: 'identity.unmatched',
              value: { action: 'link', clusterKey, clusterRevision },
            },
          },
        ]);
      }}
    >
      <span className="font-semibold">
        <FormattedMessage
          {...r.linkName}
          values={{ person: <Data>{displayName}</Data> }}
        />
      </span>
      <Data>
        {[context, clusterKey.type, clusterKey.id]
          .filter(Boolean)
          .join(separator)}
      </Data>
      {emails.length ? (
        <Data>{emails.join(separator)}</Data>
      ) : (
        <FormattedMessage {...r.noEmail} />
      )}
    </CommandButton>
  );
}

export function LinkPicker({
  item,
  own,
  open,
  saved,
}: {
  item: ReviewItem;
  own: ReviewCluster['clusterKey'] | undefined;
  open: boolean;
  saved: ReturnType<typeof linkTarget>;
}) {
  const { clusters, locked } = useEditor();
  const directory = useQuery(clusters);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const people = directory.isError ? undefined : directory.data;
  const current = saved && importIdentityKey(saved.clusterKey);
  const linked =
    saved &&
    people?.find(
      (person) =>
        person.clusterRevision === saved.clusterRevision &&
        importIdentityKey(person.clusterKey) === current,
    );
  const matches =
    open && own && people ? matchingClusters(people, own, search) : [];
  const last = Math.max(0, Math.ceil(matches.length / pageSize) - 1);
  const index = Math.min(page, last);
  const from = index * pageSize;
  const to = Math.min(matches.length, from + pageSize);
  const disabled = locked || !clusters.enabled || directory.isFetching;
  return (
    <>
      {saved && (
        <p className="font-medium">
          <FormattedMessage
            {...r.linkedTo}
            values={{
              person: (
                <Data>
                  {[
                    linked?.displayName ?? saved.clusterKey.sourceId,
                    linked?.context,
                    saved.clusterKey.type,
                    saved.clusterKey.id,
                  ]
                    .filter(Boolean)
                    .join(separator)}
                </Data>
              ),
            }}
          />
        </p>
      )}
      {open && (
        <div className="space-y-2">
          <label className="block">
            <FormattedMessage {...r.personSearch} />
            <input
              className={inputClass}
              type="search"
              autoComplete="off"
              spellCheck={false}
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setPage(0);
              }}
            />
          </label>
          {directory.isError ? (
            <>
              <p role="alert" className="text-danger">
                <FormattedMessage {...r.peopleUnavailable} />
              </p>
              <Button
                variant="outline"
                size="sm"
                disabled={disabled}
                onClick={() => {
                  void directory.refetch();
                }}
              >
                <FormattedMessage {...r.reloadPeople} />
              </Button>
            </>
          ) : !people ? (
            <Loading />
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <p role="status" className="text-muted">
                  {matches.length ? (
                    <FormattedMessage
                      {...r.peopleRange}
                      values={{ from: from + 1, to, count: matches.length }}
                    />
                  ) : (
                    <FormattedMessage {...r.noMatches} />
                  )}
                </p>
                {last > 0 && (
                  <>
                    <Button
                      variant="link"
                      size="sm"
                      aria-disabled={index === 0}
                      onClick={() => {
                        if (index > 0) setPage(index - 1);
                      }}
                    >
                      <FormattedMessage {...r.previousPeople} />
                    </Button>
                    <Button
                      variant="link"
                      size="sm"
                      aria-disabled={index === last}
                      onClick={() => {
                        if (index < last) setPage(index + 1);
                      }}
                    >
                      <FormattedMessage {...r.nextPeople} />
                    </Button>
                  </>
                )}
              </div>
              {matches.slice(from, to).map((person) => {
                const id = importIdentityKey(person.clusterKey);
                return (
                  <Match
                    key={id}
                    itemId={item.id}
                    person={person}
                    selected={!!linked && current === id}
                    disabled={disabled}
                  />
                );
              })}
            </>
          )}
        </div>
      )}
    </>
  );
}

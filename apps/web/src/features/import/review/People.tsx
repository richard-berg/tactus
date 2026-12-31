import { importIdentityKey } from '@tactus/domain/import-wizard';
import { useId, useRef, useState } from 'react';
import {
  FormattedMessage,
  FormattedNumber,
  type MessageDescriptor,
} from 'react-intl';
import { Button } from '../../../components/ui/button.tsx';
import { CommandButton } from '../../../time-travel/index.ts';
import { inputClass } from '../Frame.tsx';
import type { Decision, ReviewItem } from '../queries.ts';
import { connectorNames } from '../SourceForms.tsx';
import { AlsoApplied, Data, ReviewCard, useEditor } from './ReviewCard.tsx';
import { ReviewItemEditor } from './ReviewItemEditor.tsx';
import { PersonPicker } from './LinkPicker.tsx';
import { PeopleList } from './PeopleList.tsx';
import { r } from './messages.ts';
import {
  canSearchGrid,
  keepSeparate,
  linkTarget,
  separator,
  orderedMembers,
} from './model.ts';

type Proposal<K extends ReviewItem['kind']> = Extract<
  ReviewItem['proposal'],
  { kind: K }
>['value'];
type Person = Proposal<'identity.unmatched'>;
type Pair = Proposal<'identity.link'>;
const evidence: Record<Pair['reason'], MessageDescriptor> = {
  name: r.sameName,
  partial_name: r.partial_name,
  name_email_mismatch: r.name_email_mismatch,
  existing_entities: r.existing_entities,
};

function RecordPreview({
  person,
}: {
  person: Omit<Person, 'context'> & { context?: string };
}) {
  return (
    <div className="min-w-0 rounded-md bg-surface p-3">
      {person.context && (
        <p className="text-muted">
          <Data>{person.context}</Data>
        </p>
      )}
      <p className="text-base font-semibold">
        <Data>{person.displayName}</Data>
      </p>
      {person.emails.length === 0 ? (
        <p className="text-muted">
          <FormattedMessage {...r.noEmail} />
        </p>
      ) : (
        person.emails.map((email, index) => (
          <p key={index}>
            <Data>{email}</Data>
          </p>
        ))
      )}
    </div>
  );
}

function Answer({
  item,
  choice,
  label,
}: {
  item: ReviewItem;
  choice: Decision;
  label: MessageDescriptor;
}) {
  const { locked, submit } = useEditor();
  const selected =
    (item.decidedValue ?? item.defaultValue).value === choice.value;
  return (
    <CommandButton
      variant={selected ? 'default' : 'outline'}
      size="sm"
      aria-disabled={locked}
      aria-pressed={selected}
      onClick={() => {
        submit([{ reviewItemId: item.id, value: choice }]);
      }}
    >
      <FormattedMessage {...label} />
    </CommandButton>
  );
}

function Partition({
  item,
  group,
  proposal,
}: {
  item: ReviewItem;
  group: Extract<Decision, { kind: 'identity.partition' }>;
  proposal: Proposal<'identity.partition'>;
}) {
  const { drafts, change, submit, locked } = useEditor();
  const draft = drafts.get(item) ?? item.decidedValue ?? group;
  if (draft.kind !== 'identity.partition') return null;
  const members = orderedMembers(group.value, proposal.memberKeys);
  const positions = new Map(
    draft.value.flatMap((part, i) =>
      part.map((key) => [importIdentityKey(key), i] as const),
    ),
  );
  return (
    <>
      <p>
        <FormattedMessage {...r.groupHelp} />
      </p>
      {members.map(({ id }, index) => {
        const person = proposal.members[index];
        const linked = proposal.linked?.find((indices) =>
          indices.includes(index),
        );
        if (!person) return null;
        return (
          <div
            key={id}
            className="grid items-center gap-2 @md/card:grid-cols-[minmax(0,1fr)_10rem]"
          >
            <RecordPreview person={person} />
            <label>
              <span className="sr-only">
                <Data>{person.displayName}</Data>
              </span>
              {linked && <FormattedMessage {...r.linked} />}
              <select
                className={inputClass}
                disabled={locked}
                value={positions.get(id)}
                onChange={(event) => {
                  const groups = Array.from(
                    { length: members.length },
                    () => [] as (typeof group.value)[number],
                  );
                  for (const [i, member] of members.entries()) {
                    const target =
                      index === i || linked?.includes(i)
                        ? Number(event.target.value)
                        : positions.get(member.id);
                    if (target === undefined || !groups[target]) return;
                    groups[target].push(member.key);
                  }
                  change(item, {
                    kind: group.kind,
                    value: groups.filter((part) => part.length),
                  });
                }}
              >
                {members.map((member, i) => (
                  <option key={member.id} value={i}>
                    <FormattedMessage
                      {...r.groupNumber}
                      values={{ number: i + 1 }}
                    />
                  </option>
                ))}
              </select>
            </label>
          </div>
        );
      })}
      <CommandButton
        size="sm"
        aria-disabled={locked}
        onClick={() => {
          submit([{ reviewItemId: item.id, value: draft }]);
        }}
      >
        <FormattedMessage {...r.save} />
      </CommandButton>
    </>
  );
}

function Unmatched({ item, person }: { item: ReviewItem; person: Person }) {
  const [open, setOpen] = useState(false);
  const { locked } = useEditor();
  const saved = linkTarget(item.decidedValue ?? item.defaultValue);
  return (
    <ReviewCard item={item}>
      <RecordPreview person={person} />
      {person.conflict && (
        <p className="text-warning">
          <FormattedMessage {...r.linkConflict} />
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Answer
          item={item}
          label={r.create}
          choice={{ kind: 'identity.unmatched', value: 'create' }}
        />
        <Answer
          item={item}
          label={r.skip}
          choice={{ kind: 'identity.unmatched', value: 'skip' }}
        />
        {person.clusterKey && (
          <CommandButton
            size="sm"
            variant={saved ? 'default' : 'outline'}
            aria-expanded={open}
            aria-disabled={locked}
            onClick={() => {
              if (!locked) setOpen(!open);
            }}
          >
            <FormattedMessage {...r.linkTo} />
          </CommandButton>
        )}
      </div>
      {!person.clusterKey && (
        <p className="text-muted">
          <FormattedMessage {...r.legacyPerson} />
        </p>
      )}
      {((open && person.clusterKey) || saved) && (
        <PersonPicker
          item={item}
          open={open && !!person.clusterKey}
          saved={saved}
        />
      )}
    </ReviewCard>
  );
}

function GridRow({
  item,
  row,
}: {
  item: ReviewItem;
  row: Proposal<'attendance.unresolved_row'>;
}) {
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(false);
  const { submit, locked } = useEditor();
  const selected = item.decidedValue ?? item.defaultValue;
  if (selected.kind !== 'attendance.unresolved_row') return null;
  const canSearch = canSearchGrid(row);
  const searching = canSearch && open;
  const assigned =
    selected.value.action === 'assign' ? selected.value : undefined;
  const current = assigned && importIdentityKey(assigned.clusterKey);
  const person = row.matches.find(
    (match) => importIdentityKey(match.clusterKey) === current,
  );
  // A saved key can identify someone outside the suggestions, or a former alias.
  const saved = canSearch && (searching || !person) ? assigned : undefined;
  const filterSuggestions = !searching && row.matches.length > 1;
  const query = filterSuggestions ? search.trim().toLowerCase() : '';
  const matches = searching
    ? []
    : row.matches.filter((match) =>
        match.displayName.toLowerCase().includes(query),
      );
  return (
    <>
      <p className="font-semibold">
        <Data>{row.rowName}</Data>
      </p>
      <p>
        <FormattedMessage {...r[row.resolution]} />
        {separator}
        <FormattedMessage {...r.gridSize} values={{ count: row.cellCount }} />
      </p>
      {row.conflict && (
        <p className="text-warning">
          <FormattedMessage {...r.gridConflict} />
        </p>
      )}
      {!canSearch && (
        <p className="text-muted">
          <FormattedMessage {...r.gridLinked} />
        </p>
      )}
      {assigned && !saved && (
        <p className="font-medium">
          <FormattedMessage
            {...r.assigned}
            values={{
              person: (
                <Data>
                  {[
                    person?.displayName ?? assigned.clusterKey.sourceId,
                    assigned.clusterKey.type,
                    assigned.clusterKey.id,
                  ].join(separator)}
                </Data>
              ),
            }}
          />
        </p>
      )}
      {filterSuggestions && (
        <label className="block">
          <FormattedMessage {...r.assign} />
          <input
            type="search"
            autoComplete="off"
            className={inputClass}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
            }}
          />
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        {!searching &&
          matches.length === 0 &&
          (!assigned || filterSuggestions) && (
            <p className="text-muted">
              <FormattedMessage
                {...(row.matches.length ? r.noMatches : r.noSuggestions)}
              />
            </p>
          )}
        {matches.map(({ displayName, clusterKey }) => {
          const key = importIdentityKey(clusterKey);
          return (
            <CommandButton
              key={key}
              size="sm"
              variant={key === current ? 'default' : 'outline'}
              aria-pressed={key === current}
              aria-disabled={locked}
              onClick={() => {
                submit([
                  {
                    reviewItemId: item.id,
                    value: {
                      kind: 'attendance.unresolved_row',
                      value: { action: 'assign', clusterKey },
                    },
                  },
                ]);
              }}
            >
              <Data>{displayName}</Data>
              {row.matches.length > 1 && (
                <Data>
                  {clusterKey.type}
                  {separator}
                  {clusterKey.id}
                </Data>
              )}
            </CommandButton>
          );
        })}
        <CommandButton
          size="sm"
          variant={current ? 'outline' : 'default'}
          aria-pressed={!current}
          aria-disabled={locked}
          onClick={() => {
            submit([
              {
                reviewItemId: item.id,
                value: {
                  kind: 'attendance.unresolved_row',
                  value: { action: 'drop' },
                },
              },
            ]);
          }}
        >
          <FormattedMessage {...r.drop} />
        </CommandButton>
        {canSearch && (
          <CommandButton
            size="sm"
            variant="outline"
            aria-expanded={searching}
            aria-disabled={locked}
            onClick={() => {
              if (!locked) setOpen(!open);
            }}
          >
            <FormattedMessage
              {...(searching ? r.hideSearch : r.searchAllPeople)}
            />
          </CommandButton>
        )}
      </div>
      {(searching || saved) && (
        <PersonPicker item={item} open={searching} saved={saved} />
      )}
    </>
  );
}

function PersonCard({ item }: { item: ReviewItem }) {
  const { proposal } = item;
  switch (proposal.kind) {
    case 'identity.link':
    case 'identity.email_match':
    case 'identity.shared_email': {
      const reason =
        proposal.kind === 'identity.link'
          ? evidence[proposal.value.reason]
          : proposal.kind === 'identity.email_match'
            ? r.matchingEmail
            : r.shared;
      return (
        <ReviewCard
          item={item}
          title={
            <mark className="rounded-md bg-accent/10 px-2 py-1 text-accent">
              <FormattedMessage {...reason} />
            </mark>
          }
        >
          <div className="grid gap-2 @md/card:grid-cols-2">
            <RecordPreview person={proposal.value.left} />
            <RecordPreview person={proposal.value.right} />
          </div>
          <div className="flex flex-wrap gap-2">
            {keepSeparate(item) ? (
              <p className="w-full">
                <FormattedMessage {...r.keepSeparate} />
              </p>
            ) : (
              <Answer
                item={item}
                label={r.same}
                choice={{ kind: proposal.kind, value: 'same' }}
              />
            )}
            <Answer
              item={item}
              label={r.different}
              choice={{ kind: proposal.kind, value: 'different' }}
            />
          </div>
        </ReviewCard>
      );
    }
    case 'identity.unmatched':
      return <Unmatched item={item} person={proposal.value} />;
    case 'people.emails':
      return (
        <ReviewCard item={item}>
          <RecordPreview person={proposal.value} />
          <p>
            <FormattedMessage {...r.first} />
          </p>
        </ReviewCard>
      );
    case 'structure.section_disagreement':
      return (
        <ReviewCard item={item}>
          <p className="font-semibold">
            <Data>{proposal.value.displayName}</Data>
            {separator}
            <Data>{proposal.value.season}</Data>
          </p>
          <div className="grid gap-2 @md/card:grid-cols-2">
            {(['monday', 'choirgenius'] as const).map((key) => (
              <div className="space-y-2 rounded-md bg-surface p-3" key={key}>
                <p>
                  <Data>{connectorNames[key]}</Data>
                </p>
                <SectionChoice
                  item={item}
                  source={key}
                  label={proposal.value[key]}
                />
              </div>
            ))}
          </div>
        </ReviewCard>
      );
    case 'identity.partition':
      return (
        <ReviewCard item={item}>
          {item.defaultValue.kind === 'identity.partition' && (
            <Partition
              item={item}
              proposal={proposal.value}
              group={item.defaultValue}
            />
          )}
        </ReviewCard>
      );
    case 'attendance.unresolved_row':
      return (
        <ReviewCard item={item}>
          <GridRow item={item} row={proposal.value} />
        </ReviewCard>
      );
    default:
      return <ReviewItemEditor item={item} />;
  }
}

function SectionChoice({
  item,
  source,
  label,
}: {
  item: ReviewItem;
  source: 'monday' | 'choirgenius';
  label: string;
}) {
  const { locked, submit } = useEditor();
  const selected = (item.decidedValue ?? item.defaultValue).value === source;
  return (
    <CommandButton
      size="sm"
      variant={selected ? 'default' : 'outline'}
      aria-pressed={selected}
      aria-disabled={locked}
      onClick={() => {
        submit([
          {
            reviewItemId: item.id,
            value: { kind: 'structure.section_disagreement', value: source },
          },
        ]);
      }}
    >
      <Data>{label}</Data>
    </CommandButton>
  );
}

const tabs = [r.needs, r.email, r.unmatched, r.grid];
function tab({ kind }: ReviewItem): number {
  if (
    kind === 'identity.email_match' ||
    kind === 'identity.shared_email' ||
    kind === 'people.emails'
  )
    return 1;
  if (kind === 'identity.unmatched') return 2;
  if (kind === 'attendance.unresolved_row') return 3;
  return 0;
}
export function People({ items }: { items: ReviewItem[] }) {
  const root = useId();
  const list = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState(() => {
    const first = items.find((item) => item.status === 'pending') ?? items[0];
    return first ? tab(first) : 0;
  });
  const groups = Map.groupBy(items, tab);
  const rows = groups.get(selected) ?? [];
  const pending = groups.get(0)?.filter((item) => item.status === 'pending');
  return (
    <>
      <div
        role="tablist"
        ref={list}
        className="flex flex-wrap gap-1 border-b border-line/25"
      >
        {tabs.map((label, index) => (
          <Button
            key={label.id}
            role="tab"
            id={root + String(index)}
            variant="link"
            size="sm"
            className="rounded-none border-b-2 border-transparent px-2 no-underline hover:underline aria-selected:border-accent aria-selected:font-bold"
            aria-controls={root + 'panel'}
            aria-selected={selected === index}
            tabIndex={selected === index ? 0 : -1}
            onClick={() => {
              setSelected(index);
            }}
            onKeyDown={(event) => {
              const next = {
                ArrowRight: (index + 1) % tabs.length,
                ArrowLeft: (index + tabs.length - 1) % tabs.length,
                Home: 0,
                End: tabs.length - 1,
              };
              if (!Object.hasOwn(next, event.key)) return;
              event.preventDefault();
              const target = next[event.key as keyof typeof next];
              setSelected(target);
              list.current?.querySelectorAll('button')[target]?.focus();
            }}
          >
            <FormattedMessage {...label} />
            <span className="tabular-nums">
              <FormattedNumber
                value={(index === 0 ? pending : groups.get(index))?.length ?? 0}
              />
            </span>
          </Button>
        ))}
      </div>
      <div
        key={selected}
        id={root + 'panel'}
        aria-labelledby={root + String(selected)}
        role="tabpanel"
        className="space-y-3"
      >
        {!rows.length ? (
          <p>
            <FormattedMessage {...r.empty} />
          </p>
        ) : (
          <AlsoApplied
            items={rows}
            render={(part) => (
              <PeopleList
                items={part}
                render={(item) => <PersonCard item={item} />}
              />
            )}
          />
        )}
      </div>
    </>
  );
}

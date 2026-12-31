import { Temporal } from '@tactus/clock';
import {
  createContext,
  useContext,
  useId,
  useState,
  type ReactNode,
} from 'react';
import { FormattedMessage, useIntl } from 'react-intl';
import { formatPlainDate } from '../../../format/index.ts';
import { schedule } from '../../../schedule/messages.ts';
import { CommandButton } from '../../../time-travel/index.ts';
import { CommandError } from '../Frame.tsx';
import { m } from '../messages.ts';
import { reviewLabels } from '../Summary.tsx';
import type { Decision, ReviewItem } from '../queries.ts';
import type { useReview } from './useReview.ts';
import { r } from './messages.ts';
import { writable } from './model.ts';

interface Editor extends Pick<
  ReturnType<typeof useReview>,
  'locked' | 'submit' | 'target' | 'failure' | 'updating' | 'clusters'
> {
  drafts: ReadonlyMap<ReviewItem, Decision>;
  change: (item: ReviewItem, value: Decision) => void;
}
export const EditorContext = createContext<Editor | null>(null);
export function useEditor() {
  const editor = useContext(EditorContext);
  if (!editor) throw new Error('Missing review editor');
  return editor;
}

export function Data({ children }: { children: ReactNode }) {
  return <bdi data-i18n-exempt>{children}</bdi>;
}

export function Period({
  startsOn,
  endsOn,
}: {
  startsOn: string;
  endsOn: string;
}) {
  const { locale } = useIntl();
  const format = (value: string) =>
    formatPlainDate(Temporal.PlainDate.from(value), { locale });
  return (
    <Data>
      {startsOn === endsOn ? (
        format(startsOn)
      ) : (
        <FormattedMessage
          {...schedule.period}
          values={{ from: format(startsOn), to: format(endsOn) }}
        />
      )}
    </Data>
  );
}

export function Status({ item }: { item: ReviewItem }) {
  const status = {
    pending: r.needs,
    decided: m.decided,
    defaulted: m.suggested,
  };
  return (
    <span className="flex flex-wrap items-center gap-2 text-sm">
      <span
        className={
          item.status === 'pending'
            ? 'font-semibold text-warning'
            : item.status === 'decided'
              ? 'font-medium text-success'
              : 'text-muted'
        }
      >
        <FormattedMessage {...status[item.status]} />
      </span>
      {item.changedSinceDecision && (
        <span className="rounded-md bg-surface px-2 py-1 font-semibold">
          <FormattedMessage {...r.changed} />
        </span>
      )}
    </span>
  );
}

export function ReviewCard({
  item,
  children,
  title,
}: {
  item: ReviewItem;
  children: ReactNode;
  title?: ReactNode;
}) {
  const { locked, submit, target, failure, updating } = useEditor();
  const id = useId();
  const inline = target === item.id ? failure : undefined;
  return (
    <article
      data-review-error={inline ? true : undefined}
      aria-labelledby={id}
      tabIndex={-1}
      className="@container/card min-w-0 space-y-3 rounded-lg border border-line/35 bg-bg p-4 text-sm"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 id={id} className="text-base font-semibold">
          {title ?? (
            <FormattedMessage {...(reviewLabels.get(item.kind) ?? r.unknown)} />
          )}
        </h3>
        <Status item={item} />
      </div>
      {children}
      {target === item.id && updating && (
        <p role="status">
          <FormattedMessage {...r.updating} />
        </p>
      )}
      {inline?.message === r.invalid && item.kind === 'structure.season' ? (
        <p role="alert" className="text-danger">
          <FormattedMessage {...r.invalidSeason} />
        </p>
      ) : inline?.message === r.invalid &&
        item.kind === 'identity.unmatched' ? (
        <p role="alert" className="text-danger">
          <FormattedMessage {...r.invalidLink} />
        </p>
      ) : (
        <CommandError failure={inline} />
      )}
      {item.status === 'decided' && writable(item.defaultValue) && (
        <CommandButton
          variant="link"
          size="sm"
          aria-disabled={locked}
          onClick={(event) => {
            if (!locked) {
              event.currentTarget
                .closest('article')
                ?.focus({ preventScroll: true });
              submit(item.id);
            }
          }}
        >
          <FormattedMessage {...r.reset} />
        </CommandButton>
      )}
    </article>
  );
}

export function AlsoApplied({
  items,
  render,
}: {
  items: ReviewItem[];
  render: (items: ReviewItem[]) => ReactNode;
}) {
  // Resolving a reopened conflict can clear its blocking flag. Keep cards
  // already shown outside the disclosure in place until this view closes.
  const [shown, setShown] = useState(() => new Set<string>());
  const groups = Map.groupBy(
    items,
    (item) => item.blocking || item.status === 'pending' || shown.has(item.id),
  );
  const required = groups.get(true) ?? [];
  const optional = groups.get(false) ?? [];
  if (required.some((item) => !shown.has(item.id)))
    setShown(new Set(required.map((item) => item.id)));
  return (
    <>
      {required.length > 0 && render(required)}
      {optional.length > 0 && (
        <details className="space-y-3">
          <summary className="min-h-(--tactus-min-target) cursor-pointer rounded-md bg-surface px-3 py-3 text-sm font-semibold">
            <FormattedMessage {...r.also} values={{ count: optional.length }} />
          </summary>
          {render(optional)}
        </details>
      )}
    </>
  );
}

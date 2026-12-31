import { Link, useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { FormattedMessage } from 'react-intl';
import { Button } from '../../../components/ui/button.tsx';
import { useOrg } from '../../../org/index.ts';
import { NotFoundPage } from '../../../routes/NotFoundPage.tsx';
import { PageError } from '../../../shell/Shell.tsx';
import { CommandButton, CommandGroup } from '../../../time-travel/index.ts';
import { CommandError, Frame, Loading } from '../Frame.tsx';
import { m } from '../messages.ts';
import type { ReviewItem, Decision } from '../queries.ts';
import { WipeNotice, wipeNoticeId } from '../RunPage.tsx';
import { pendingCount } from '../Summary.tsx';
import { r } from './messages.ts';
import { screenOf, screens, suggestions } from './model.ts';
import { People } from './People.tsx';
import { EditorContext, AlsoApplied } from './ReviewCard.tsx';
import { ReviewItemEditor } from './ReviewItemEditor.tsx';
import { ReviewNav } from './ReviewNav.tsx';
import { Schedule } from './Schedule.tsx';
import { Structure } from './Structure.tsx';
import { useReview } from './useReview.ts';

const help = {
  people: r.peopleHelp,
  structure: r.structureHelp,
  schedule: r.scheduleHelp,
  values: r.valuesHelp,
};

export function ReviewPage() {
  const { screen: segment, runId } = useParams({ strict: false });
  const screen = screens.find((s) => s === segment);
  const org = useOrg();
  const review = useReview(screen ? (runId ?? '') : '');
  const { run, list, updating, locked, progress, submit, target, failure } =
    review;
  const [drafts, setDrafts] = useState(new Map<ReviewItem, Decision>());
  if (review.unconfirmed)
    return (
      <Frame page="review">
        <p role="alert">
          <FormattedMessage {...r.unconfirmed} />
        </p>
      </Frame>
    );
  const error = run.error ?? list.error;
  if (error) return <PageError error={error} />;
  if (!screen || run.data === null) return <NotFoundPage />;
  if (!run.data) return <Loading />;
  const rows = list.data?.items ?? [];
  const items = rows.filter((item) => screenOf(item.kind) === screen);
  const pending = suggestions(items);
  const open = run.data.status === 'awaiting_review' || updating;
  const ready =
    Boolean(list.data) &&
    !updating &&
    open &&
    !failure &&
    !pendingCount(run.data);
  function change(item: ReviewItem, value: Decision) {
    // Structural sharing retains unchanged items across refetches. Never
    // apply an old draft to a replacement proposal or a new saved choice.
    setDrafts((previous) =>
      new Map([...previous].filter(([row]) => rows.includes(row))).set(
        item,
        value,
      ),
    );
  }
  return (
    <Frame page="review">
      <WipeNotice run={run.data} />
      <div className="grid items-start gap-5 @3xl/import:grid-cols-[11rem_minmax(0,1fr)]">
        <div className="space-y-3 @3xl/import:sticky @3xl/import:top-4">
          <ReviewNav run={run.data} screen={screen} />
          <Button
            variant={ready ? 'default' : 'outline'}
            className="w-full"
            size="sm"
            asChild
          >
            <Link
              to="/o/$orgSlug/admin/import/runs/$runId"
              params={{ orgSlug: org.slug, runId: run.data.id }}
            >
              <FormattedMessage {...m.viewRun} />
            </Link>
          </Button>
        </div>
        <section className="review-editor @container/editor min-w-0 space-y-4">
          <CommandGroup
            descriptionId={
              run.data.wipe && run.data.autoCommit && !run.data.wipedAt
                ? wipeNoticeId
                : undefined
            }
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xl font-semibold">
                <FormattedMessage {...r[screen]} />
              </h2>
              {open && pending.length > 0 && (
                <CommandButton
                  size="sm"
                  aria-disabled={locked}
                  onClick={() => {
                    submit(pending, 'suggestions');
                  }}
                >
                  <FormattedMessage
                    {...r.acceptAll}
                    values={{ count: pending.length }}
                  />
                </CommandButton>
              )}
            </div>
            <p className="text-sm text-muted">
              <FormattedMessage {...help[screen]} />
            </p>
            <div role="status" className="text-sm font-semibold empty:hidden">
              {updating && (
                <p>
                  <FormattedMessage {...r.updating} />
                </p>
              )}
              {progress.total > 1 &&
                (updating || progress.stale || failure) && (
                  <p>
                    <FormattedMessage
                      {...r.progress}
                      values={{ ...progress }}
                    />
                  </p>
                )}
              {progress.stale && (
                <p>
                  <FormattedMessage {...(target ? r.staleItem : r.stale)} />
                </p>
              )}
              {ready && !progress.stale && (
                <p className="text-success">
                  <FormattedMessage {...r.ready} />
                </p>
              )}
            </div>
            {failure && (
              <div className="review-error-fallback">
                <CommandError failure={failure} />
              </div>
            )}
            <EditorContext value={{ ...review, drafts, change }}>
              {!open ? (
                <p>
                  <FormattedMessage {...r.notReady} />
                </p>
              ) : !list.data?.reviewRevision ? (
                !updating && <Loading />
              ) : items.length === 0 ? (
                <p>
                  <FormattedMessage {...r.empty} />
                </p>
              ) : screen === 'people' ? (
                <People items={items} />
              ) : screen === 'structure' ? (
                <Structure items={items} />
              ) : screen === 'schedule' ? (
                <Schedule items={items} all={rows} />
              ) : (
                <AlsoApplied
                  items={items}
                  render={(part) =>
                    part.map((item) => (
                      <ReviewItemEditor key={item.id} item={item} />
                    ))
                  }
                />
              )}
            </EditorContext>
          </CommandGroup>
        </section>
      </div>
    </Frame>
  );
}

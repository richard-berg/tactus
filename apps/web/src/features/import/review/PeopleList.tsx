import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { FormattedMessage, useIntl } from 'react-intl';
import { Button } from '../../../components/ui/button.tsx';
import { m } from '../messages.ts';
import type { ReviewItem } from '../queries.ts';
import { r } from './messages.ts';

// Only large lists need their own scroll area. Measure actual card heights
// (partition sizes vary) and leave space for offscreen records. Keep the
// focused card mounted, even when scrolling away with a mouse or touch.
export function PeopleList({
  items,
  render,
}: {
  items: ReviewItem[];
  render: (item: ReviewItem) => ReactNode;
}) {
  const intl = useIntl();
  const viewport = useRef<HTMLDivElement>(null);
  const [sizes, setSizes] = useState(new Map<string, number>());
  const [top, setTop] = useState(0);
  const [focus, setFocus] = useState<string>();
  const firstPending = items.findIndex((item) => item.status === 'pending');
  const pendingRow = useRef<HTMLDivElement>(null);
  const jumpTop = useRef<number | null>(null);
  const virtual = items.length > 80;
  const start: number[] = [];
  let height = 0;
  for (const item of items) {
    start.push(height);
    height += sizes.get(item.id) ?? 300;
  }
  const first = virtual
    ? Math.max(0, start.findLastIndex((y) => y <= top) - 4)
    : 0;
  const last = virtual
    ? Math.min(
        items.length,
        Math.max(first + 12, start.findLastIndex((y) => y <= top + 1200) + 5),
      )
    : items.length;
  // Rows mounted just above a jump destination can grow after measurement.
  // Follow the focused card as its offset changes until the user scrolls
  // or moves focus. Keep the start of an oversized partition visible.
  const pendingId = items[firstPending]?.id;
  const pendingTop = start[firstPending];
  useLayoutEffect(() => {
    if (jumpTop.current === null || focus !== pendingId) return;
    const root = viewport.current;
    const card = pendingRow.current?.querySelector('article');
    if (!root || !card || root.scrollTop !== jumpTop.current) return;
    const available = Math.min(root.clientHeight, window.innerHeight);
    card.focus({ preventScroll: true });
    card.scrollIntoView({
      block: card.clientHeight > available ? 'start' : 'center',
    });
    jumpTop.current = root.scrollTop;
  }, [focus, pendingId, pendingTop, height]);
  useLayoutEffect(() => {
    const root = viewport.current;
    if (!root || !virtual) return;
    const resize = new ResizeObserver((entries) => {
      setSizes((previous) => {
        let updated = previous;
        for (const { target, borderBoxSize } of entries) {
          const id = target.getAttribute('data-review-id');
          const size = borderBoxSize[0]?.blockSize;
          if (!id || !size || previous.get(id) === size) continue;
          if (previous === updated) updated = new Map(previous);
          updated.set(id, size);
        }
        return updated;
      });
    });
    for (const row of root.querySelectorAll('[data-review-id]'))
      resize.observe(row);
    return () => {
      resize.disconnect();
    };
  }, [virtual, items, first, last, focus]);
  return (
    <>
      {firstPending > 0 && (
        <Button
          size="sm"
          variant="link"
          onClick={() => {
            jumpTop.current = viewport.current?.scrollTop ?? null;
            setFocus(pendingId);
          }}
        >
          <FormattedMessage {...r.firstPending} />
        </Button>
      )}
      <div
        ref={viewport}
        role="list"
        aria-label={intl.formatMessage(m.people)}
        className={virtual ? 'max-h-[75vh] overflow-y-auto rounded-md p-1' : ''}
        onScroll={(event) => {
          const next = event.currentTarget.scrollTop;
          if (next !== jumpTop.current) jumpTop.current = null;
          setTop(next);
        }}
      >
        <div
          className="relative"
          role="presentation"
          style={virtual ? { height } : undefined}
        >
          {items.map((item, index) => {
            if ((index < first || index >= last) && item.id !== focus)
              return null;
            return (
              <div
                key={item.id}
                ref={index === firstPending ? pendingRow : undefined}
                role="listitem"
                aria-posinset={index + 1}
                aria-setsize={items.length}
                data-review-id={item.id}
                className={virtual ? 'absolute inset-x-0 pb-3' : 'pb-3'}
                style={virtual ? { top: start[index] } : undefined}
                onFocus={() => {
                  setFocus(item.id);
                }}
                onBlur={() => {
                  jumpTop.current = null;
                  setFocus(undefined);
                }}
              >
                {render(item)}
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}

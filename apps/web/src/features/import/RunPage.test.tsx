import { FixedClock, Temporal } from '@tactus/clock';
import { ORG_A } from '@tactus/test-db/fixtures';
import { renderToStaticMarkup } from 'react-dom/server';
import { IntlProvider } from 'react-intl';
import { expect, test } from 'vitest';
import { OrgContext } from '../../org/index.ts';
import { TimeTravelContext } from '../../time-travel/hooks.ts';
import { CommandButton, CommandGroup } from '../../time-travel/index.ts';
import { createTimeTravelState } from '../../time-travel/state.ts';
import type { RunSummary } from './queries.ts';
import { WipeNotice, wipeNoticeId } from './RunPage.tsx';

const clock = new FixedClock(Temporal.Instant.from('2026-11-01T12:01:00Z'));
const wipedAt = clock.now().toString();
const membership = {
  org: {
    id: ORG_A,
    slug: 'example-choir',
    name: 'Example Choir',
    status: 'evaluation' as const,
    locale: 'en',
    timeZone: 'America/New_York',
  },
  capabilities: [],
  orgPersonId: '01920000-0000-7000-8000-000000005708',
  displayName: 'Example Person',
};

function notice(overrides: Partial<RunSummary>) {
  const run: RunSummary & { requiresWipe: boolean } = {
    id: '01920000-0000-7000-8000-000000005701',
    mode: 'replay',
    status: 'awaiting_review',
    autoCommit: true,
    wipe: true,
    requiresWipe: false,
    wipedAt: null,
    startedAt: clock.now().subtract({ minutes: 1 }).toString(),
    finishedAt: null,
    errorCode: null,
    ...overrides,
  };
  return renderToStaticMarkup(
    <IntlProvider locale="en">
      <OrgContext value={{ membership, capabilities: new Set() }}>
        <WipeNotice run={run} />
      </OrgContext>
    </IntlProvider>,
  );
}

test('only a requested wipe warns about the action that can delete evaluation data', () => {
  expect(notice({ wipe: false })).toBe('');
  expect(notice({ autoCommit: false })).toContain(
    'Choosing Commit permanently deletes',
  );
  expect(notice({})).toContain('Saving the last answer can trigger the wipe');
  expect(notice({ status: 'committing' })).toContain(
    'Committing this import permanently deletes',
  );
});

test('the shared wipe warning preserves individual descriptions and time travel protections', () => {
  const state = createTimeTravelState(null);
  const render = () =>
    renderToStaticMarkup(
      <IntlProvider locale="en">
        <OrgContext value={{ membership, capabilities: new Set() }}>
          <TimeTravelContext value={state}>
            <CommandGroup descriptionId={wipeNoticeId}>
              <CommandButton aria-describedby="details">Save</CommandButton>
            </CommandGroup>
          </TimeTravelContext>
        </OrgContext>
      </IntlProvider>,
    );
  const live = render();
  expect(live).toContain(`aria-describedby="details ${wipeNoticeId}"`);
  expect(live).not.toContain('disabled=""');

  state.set(ORG_A, clock.now());
  const locked = render();
  const explanation = locked.match(/<p id="([^"]+)"/u)?.[1] ?? '';
  expect(explanation).not.toBe('');
  expect(locked).toContain('disabled=""');
  expect(locked).toContain('Exit time travel to make changes.');
  expect(locked).toContain(
    `aria-describedby="details ${wipeNoticeId} ${explanation}"`,
  );
});

test('the wipe time distinguishes a failed replay from a failed wipe and uses the organization’s zone', () => {
  const failed = { status: 'failed', errorCode: 'commit_conflict' } as const;
  expect(notice(failed)).toContain('ended before the wipe');
  expect(notice({ status: 'cancelled' })).toContain('ended before the wipe');
  const after = notice({ ...failed, wipedAt });
  expect(after).toContain('import failed after Tactus permanently deleted');
  expect(after).toContain(`dateTime="${wipedAt}"`);
  expect(after).toMatch(/Nov 1, 2026, 7:01\sAM/);
});

test.each(['awaiting_review', 'mapping', 'committing', 'committed'] as const)(
  'a finished wipe stays visible without warning of a second wipe during %s',
  (status) => {
    const after = notice({ status, wipedAt });
    expect(after).toContain('deleted');
    expect(after).toContain(`dateTime="${wipedAt}"`);
    expect(after).not.toContain('Saving the last answer');
    if (status === 'awaiting_review')
      expect(after).toContain('Review new decisions');
  },
);

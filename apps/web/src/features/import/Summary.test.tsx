// @vitest-environment jsdom
import { FixedClock, Temporal } from '@tactus/clock';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'react-intl';
import { expect, test } from 'vitest';
import type { Run } from './queries.ts';
import { Entities } from './Summary.tsx';

const labels = {
  org_person: 'People',
  event_type: 'Event types',
  production: 'Productions',
  event: 'Events',
  audition_stage_def: 'Audition stages',
  custom_field_def: 'Custom fields',
  audition: 'Auditions',
  roster_state_def: 'Roster statuses',
  roster_entry: 'Roster entries',
  roster_event_override: 'Event roster overrides',
  attendance_value_def: 'Attendance options',
  org_settings: 'Organization settings',
  attendance_policy: 'Attendance policies',
  rsvp: 'RSVPs',
  attendance: 'Attendance entries',
  future_type: 'Other records',
};

test.each(['awaiting_review', 'committed'] as const)(
  'the %s summary pairs each mapped record type with its own counts',
  (status) => {
    const clock = new FixedClock(Temporal.Instant.from('2026-11-01T12:01:00Z'));
    const final = status === 'committed';
    const counts: Run['counts'] = { entities: {}, reviews: {} };
    for (const [i, key] of Object.keys(labels).entries()) {
      if (final)
        counts.entities[key] = { created: i + 1, updated: 2, unchanged: 3 };
      else (counts.planned ??= {})[key] = i + 1;
    }
    const run: Run = {
      id: '01920000-0000-7000-8000-000000005701',
      mode: 'initial',
      status,
      autoCommit: false,
      wipe: false,
      wipedAt: null,
      startedAt: clock.now().subtract({ minutes: 1 }).toString(),
      finishedAt: final ? clock.now().toString() : null,
      errorCode: null,
      progress: { phase: status, done: 0 },
      counts,
    };
    const container = document.createElement('div');
    const app = createRoot(container);
    try {
      flushSync(() => {
        app.render(
          <IntlProvider locale="en">
            <Entities run={run} />
          </IntlProvider>,
        );
      });
      const rows = [...container.querySelectorAll('li')];
      expect(rows.map((row) => row.querySelector('h3')?.textContent)).toEqual(
        Object.values(labels),
      );
      for (const [i, row] of rows.entries()) {
        const values = [...row.querySelectorAll('p, dd')].map(
          (cell) => cell.textContent,
        );
        expect(values).toEqual(
          final ? [String(i + 1), '2', '3'] : [String(i + 1)],
        );
      }
    } finally {
      app.unmount();
    }
  },
);

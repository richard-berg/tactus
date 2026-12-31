import { Link } from '@tanstack/react-router';
import { FormattedMessage, useIntl } from 'react-intl';
import { useOrg } from '../../../org/index.ts';
import type { Run } from '../queries.ts';
import { screenOf, screens, type Screen } from './model.ts';
import { r } from './messages.ts';

export function ReviewNav({ run, screen }: { run: Run; screen?: Screen }) {
  const org = useOrg();
  const intl = useIntl();
  const pending = { people: 0, structure: 0, schedule: 0, values: 0 };
  for (const [kind, counts] of Object.entries(run.counts.reviews))
    pending[screenOf(kind)] += counts.pending;
  return (
    <nav
      aria-label={intl.formatMessage(r.sections)}
      className={
        screen
          ? 'grid gap-1 @xs/import:grid-cols-2 @3xl/import:grid-cols-1'
          : 'grid gap-2 @xs/import:grid-cols-2 @3xl/import:grid-cols-4'
      }
    >
      {screens.map((key) => (
        <Link
          key={key}
          className="flex min-h-(--tactus-min-target) flex-wrap items-center justify-between gap-1 rounded-md bg-surface px-3 py-2 text-sm font-semibold hover:underline aria-[current=page]:bg-accent aria-[current=page]:text-on-accent aria-[current=page]:underline"
          to="/o/$orgSlug/admin/import/runs/$runId/review/$screen"
          params={{ orgSlug: org.slug, runId: run.id, screen: key }}
        >
          <FormattedMessage {...r[key]} />
          <span className="tabular-nums">
            {intl.formatNumber(pending[key])}
          </span>
        </Link>
      ))}
    </nav>
  );
}

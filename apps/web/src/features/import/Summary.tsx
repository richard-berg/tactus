import type { components } from '@tactus/api-client';
import { FormattedMessage, useIntl, type MessageDescriptor } from 'react-intl';
import { formatNumber } from '../../format/index.ts';
import { m } from './messages.ts';
import { r } from './review/messages.ts';
import type { Run } from './queries.ts';

const entityNames = new Map([
  ['org_person', m.people],
  ['ensemble', m.ensembles],
  ['season', m.seasons],
  ['section', m.sections],
  ['person_group', m.groups],
  ['position', m.positions],
  ['section_assignment', m.assignments],
  ['group_membership', m.memberships],
  ['position_holder', m.holders],
  ['event_type', r.eventTypes],
  ['production', r.productions],
  ['event', m.events],
  ['audition_stage_def', m.auditionStages],
  ['custom_field_def', m.customFields],
  ['audition', m.auditions],
  ['roster_state_def', r.statusLabel],
  ['roster_entry', m.rosterEntries],
  ['roster_event_override', m.rosterOverrides],
  ['attendance_value_def', r.defs],
  ['org_settings', m.orgSettings],
  ['attendance_policy', m.attendancePolicies],
  ['rsvp', m.rsvps],
  ['attendance', m.attendanceEntries],
]);
const reviewNames: Record<
  components['schemas']['ReviewItem']['kind'],
  MessageDescriptor
> = {
  'identity.email_match': m.emailMatch,
  'identity.shared_email': m.sharedEmail,
  'identity.link': m.link,
  'identity.partition': m.partition,
  'identity.unmatched': m.unmatched,
  'people.emails': m.emails,
  'structure.season_start': m.seasonStart,
  'structure.season': m.seasons,
  'structure.ensemble': m.ensembles,
  'structure.voice_part': m.voiceParts,
  'structure.section_disagreement': m.disagreement,
  'taxonomy.cg_label': m.labels,
  'taxonomy.cg_subgroup': m.subgroups,
  'taxonomy.monday_flag': m.flags,
  'schedule.event_type': r.eventTypes,
  'schedule.production': r.productions,
  'schedule.weight_rules': r.rules,
  'schedule.unplaced_events': r.unplaced,
  'auditions.result_label': r.auditionLabel,
  'auditions.group_season': r.groupSeason,
  'auditions.custom_fields': r.customFields,
  'rosters.status_label': r.statusLabel,
  'rosters.partial_override': r.partialOverride,
  'attendance.unresolved_row': r.grid,
  'rsvp.values': r.rsvp,
  'attendance.values': r.attendance,
  'attendance.skipped': r.skipped,
};
export const reviewLabels = new Map(Object.entries(reviewNames));

export function pendingCount(run: Run) {
  return Object.values(run.counts.reviews).reduce(
    (sum, item) => sum + item.pending,
    0,
  );
}

function Counts({ items }: { items: [MessageDescriptor, number][] }) {
  const { locale } = useIntl();
  return (
    <dl className="grid grid-cols-3 gap-2 text-sm">
      {items.map(([message, value]) => (
        <div key={message.id} className="min-w-0">
          <dt className="text-muted">
            <FormattedMessage {...message} />
          </dt>
          <dd className="text-lg font-semibold tabular-nums">
            {formatNumber(value, { locale })}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function Entities({ run }: { run: Run }) {
  const final = run.status === 'committed';
  const { counts } = run;
  const empty = final
    ? m.noRecords
    : counts.planned === undefined
      ? m.noPreview
      : m.noPlanned;
  const entities = final
    ? Object.entries(counts.entities)
    : Object.entries(counts.planned ?? {});
  const { locale } = useIntl();
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">
        <FormattedMessage {...(final ? m.results : m.preview)} />
      </h2>
      {entities.length === 0 ? (
        <p className="text-muted">
          <FormattedMessage {...empty} />
        </p>
      ) : (
        <ul className="divide-y divide-line/25 rounded-lg border border-line/35">
          {entities.map(([key, counts]) => (
            <li
              key={key}
              className={
                final
                  ? 'grid items-center gap-3 p-4 sm:grid-cols-[1fr_2fr]'
                  : 'flex items-center justify-between gap-3 p-4'
              }
            >
              <h3 className="font-medium">
                <FormattedMessage {...(entityNames.get(key) ?? m.other)} />
              </h3>
              {typeof counts === 'number' ? (
                <p className="font-semibold tabular-nums">
                  {formatNumber(counts, { locale })}
                </p>
              ) : (
                <Counts
                  items={[
                    [m.created, counts.created],
                    [m.updated, counts.updated],
                    [m.unchanged, counts.unchanged],
                  ]}
                />
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function ReviewCounts({
  run,
  details = false,
}: {
  run: Run;
  details?: boolean;
}) {
  const { locale } = useIntl();
  const reviews = Object.entries(run.counts.reviews);
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">
        <FormattedMessage
          {...m.pending}
          values={{ count: pendingCount(run) }}
        />
      </h2>
      {reviews.length > 0 && (
        <ul className="divide-y divide-line/25 rounded-lg bg-surface px-4">
          {reviews.map(([key, counts]) => (
            <li
              key={key}
              className={
                details
                  ? 'grid items-center gap-3 py-3 sm:grid-cols-[1fr_2fr]'
                  : 'flex items-center justify-between gap-3 py-3'
              }
            >
              <h3 className="font-medium">
                <FormattedMessage {...(reviewLabels.get(key) ?? m.other)} />
              </h3>
              {details ? (
                <Counts
                  items={[
                    [m.needsDecision, counts.pending],
                    [m.decided, counts.decided],
                    [m.suggested, counts.defaulted],
                  ]}
                />
              ) : (
                <span className="font-semibold tabular-nums">
                  {formatNumber(counts.pending, { locale })}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

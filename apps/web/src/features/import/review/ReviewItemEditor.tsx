import { FormattedMessage } from 'react-intl';
import { CommandButton } from '../../../time-travel/index.ts';
import { m } from '../messages.ts';
import type { Decision, ReviewItem } from '../queries.ts';
import { supported, type Field } from './fields.ts';
import { r } from './messages.ts';
import { separator, writable } from './model.ts';
import { Data, Period, ReviewCard, useEditor } from './ReviewCard.tsx';
import { Widgets } from './Widgets.tsx';

// Vite includes only the decision schemas generated from the API's Zod types.
declare const __TACTUS_REVIEW_FIELDS__: Record<string, Field>;
const fields = new Map(
  Object.entries(__TACTUS_REVIEW_FIELDS__).filter(([, field]) =>
    supported(field),
  ),
);

function Proposal({ item }: { item: ReviewItem }) {
  const { proposal, defaultValue } = item;
  switch (proposal.kind) {
    case 'structure.season': {
      if (defaultValue.kind !== 'structure.season') return null;
      const previous = proposal.value;
      const suggestion = defaultValue.value;
      if (
        previous.name === suggestion.name &&
        previous.startsOn === suggestion.startsOn &&
        previous.endsOn === suggestion.endsOn
      )
        return null;
      return (
        <p className="text-warning">
          <FormattedMessage
            {...r.seasonConflict}
            values={{
              name: <Data>{previous.name}</Data>,
              dates: <Period {...previous} />,
            }}
          />
        </p>
      );
    }
    case 'structure.voice_part': {
      const { label, conflictingEdit, conflictingParts, conflictingParent } =
        proposal.value;
      return (
        <>
          <p className="font-semibold">
            <Data>{label}</Data>
          </p>
          {(conflictingEdit || conflictingParts || conflictingParent) && (
            <p className="text-warning">
              <FormattedMessage {...r.conflict} />
              <br />
              <Data>
                {[
                  conflictingEdit?.name,
                  conflictingParent,
                  ...(conflictingParts ?? []),
                ]
                  .filter(Boolean)
                  .join(', ')}
              </Data>
            </p>
          )}
        </>
      );
    }
    case 'taxonomy.cg_label':
    case 'taxonomy.cg_subgroup':
    case 'taxonomy.monday_flag': {
      const value = proposal.value;
      return (
        <>
          <p className="font-semibold">
            {'flag' in value ? (
              <FormattedMessage {...r[value.flag]} />
            ) : (
              <Data>{value.name}</Data>
            )}
          </p>
          {'invalidName' in value && (
            <p className="text-warning">
              <FormattedMessage {...r.badLabel} />
            </p>
          )}
          {value.conflictingTarget && (
            <p className="text-warning">
              <FormattedMessage {...r.conflict} />
              <br />
              <Data>{value.conflictingTarget.name}</Data>
            </p>
          )}
        </>
      );
    }
    case 'auditions.result_label':
    case 'rosters.status_label': {
      const value = proposal.value;
      return (
        <>
          <p className="font-semibold">
            <Data>{value.label}</Data>
          </p>
          {('conflict' in value || 'conflictingName' in value) && (
            <p className="text-warning">
              <FormattedMessage {...r.conflict} />
            </p>
          )}
        </>
      );
    }
    case 'auditions.group_season':
      return (
        <>
          <p className="font-semibold">
            <Data>{proposal.value.groupTitle}</Data>
          </p>
          {proposal.value.conflictingSeason && (
            <p className="text-warning">
              <FormattedMessage {...r.conflict} />
              <br />
              <Data>{proposal.value.conflictingSeason}</Data>
            </p>
          )}
        </>
      );
    case 'schedule.weight_rules':
    case 'attendance.values':
    case 'rsvp.values': {
      const leaveValue =
        proposal.kind === 'attendance.values' &&
        proposal.value.conflictingLeaveValue;
      return (
        <>
          <p className="text-muted">
            <FormattedMessage {...m.preset} />
            {separator}
            <FormattedMessage {...m[proposal.value.preset]} />
          </p>
          {leaveValue && (
            <p className="text-warning">
              <FormattedMessage
                {...r.leaveConflict}
                values={{
                  name: <Data>{leaveValue}</Data>,
                  options: <FormattedMessage {...r.defs} />,
                  entries: <FormattedMessage {...r.map} />,
                }}
              />
            </p>
          )}
        </>
      );
    }
    case 'schedule.unplaced_events':
      return (
        <p>
          <FormattedMessage
            {...r.unplacedCount}
            values={{ count: proposal.value.count }}
          />
        </p>
      );
    case 'attendance.skipped':
      return (
        <p>
          <FormattedMessage {...r.skippedCount} values={proposal.value} />
        </p>
      );
    case 'schedule.event_type':
      return (
        <>
          <p>
            {proposal.value.name ? (
              <Data>{proposal.value.name}</Data>
            ) : (
              <FormattedMessage {...r.unknownType} />
            )}
          </p>
          {proposal.value.conflictingTarget && (
            <p className="text-warning">
              <FormattedMessage {...r.conflict} />
              <br />
              <Data>{proposal.value.conflictingTarget.name}</Data>
            </p>
          )}
        </>
      );
    case 'schedule.production':
      return (
        <p>
          <FormattedMessage
            {...(proposal.value.source === 'monday'
              ? r.mondayColumn
              : proposal.value.source === 'choirgenius'
                ? r.eventCluster
                : r.mappedTo)}
          />
          {separator}
          <Data>{proposal.value.title}</Data>
        </p>
      );
    case 'rosters.partial_override':
      return (
        <p className="text-muted">
          <FormattedMessage {...r.partialOverrideHelp} />
        </p>
      );
    case 'structure.ensemble':
    case 'structure.season_start':
    case 'auditions.custom_fields':
      return null;
    default:
      return (
        <p>
          <Data>{JSON.stringify(proposal.value)}</Data>
        </p>
      );
  }
}

export function ReviewItemEditor({ item }: { item: ReviewItem }) {
  const { locked, change, submit, drafts } = useEditor();
  const { defaultValue } = item;
  const selected = drafts.get(item) ?? item.decidedValue ?? defaultValue;
  const schema = fields.get(item.kind);
  const editable =
    writable(defaultValue) &&
    defaultValue.kind === item.kind &&
    selected.kind === item.kind &&
    item.proposal.kind === item.kind;
  return (
    <ReviewCard item={item}>
      <Proposal item={item} />
      {defaultValue.kind === 'structure.voice_part' &&
        defaultValue.value.action === 'none' &&
        item.status === 'pending' && (
          <p className="text-warning">
            <FormattedMessage {...r.unparsed} />
          </p>
        )}
      {!editable ? (
        <p className="text-muted">
          <FormattedMessage {...r.readonly} />
        </p>
      ) : !schema ? (
        <div className="space-y-2">
          <p>
            <Data>{JSON.stringify(selected.value)}</Data>
          </p>
          {item.status !== 'decided' && (
            <CommandButton
              size="sm"
              aria-disabled={locked}
              onClick={(event) => {
                if (locked) return;
                event.currentTarget
                  .closest('article')
                  ?.focus({ preventScroll: true });
                submit([{ reviewItemId: item.id, value: defaultValue }]);
              }}
            >
              <FormattedMessage {...r.accept} />
            </CommandButton>
          )}
        </div>
      ) : (
        <form
          className="space-y-3"
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            if (locked) return;
            // Enter can submit from a field that becomes disabled during remapping.
            event.nativeEvent.submitter?.focus();
            submit([{ reviewItemId: item.id, value: selected }]);
          }}
        >
          <fieldset className="min-w-0" disabled={locked}>
            <Widgets
              field={schema}
              value={selected.value}
              seasonNames={
                item.proposal.kind === 'auditions.group_season'
                  ? item.proposal.value.seasonNames
                  : undefined
              }
              change={(value) => {
                // The schema selected by this discriminator owns every field,
                // including union branches. The API validates the result again.
                change(item, { kind: selected.kind, value } as Decision);
              }}
            />
          </fieldset>
          <CommandButton type="submit" size="sm" aria-disabled={locked}>
            <FormattedMessage {...r.save} />
          </CommandButton>
        </form>
      )}
    </ReviewCard>
  );
}

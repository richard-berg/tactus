import { defineMessages, type MessageDescriptor } from 'react-intl';

const messages = defineMessages({
  timing: {
    id: 'policy.versions.timing',
    defaultMessage: 'When changes apply',
    description: 'Section for scheduling an attendance policy.',
  },
  expand: {
    id: 'policy.versions.expand',
    defaultMessage: 'Change how this applies',
    description: 'Reveal scheduling and adoption options.',
  },
  reset: {
    id: 'policy.versions.reset',
    defaultMessage: 'Reset to defaults',
    description: 'Clear date and production choices.',
  },
  production: {
    id: 'policy.versions.production',
    defaultMessage:
      'By default, new productions use the changes immediately. Existing productions keep their rules.',
    description: 'Default when editing a production policy.',
  },
  ensemble: {
    id: 'policy.versions.ensemble',
    defaultMessage:
      'Changes apply across the ensemble immediately unless you choose a date.',
    description: 'Default when editing a season or rolling policy.',
  },
  first: {
    id: 'policy.versions.first',
    defaultMessage:
      'The first policy covers existing productions and must take effect by the time you save it.',
    description: 'First-time policy configuration.',
  },
  date: {
    id: 'policy.versions.date',
    defaultMessage: 'Choose an effective date',
    description: 'Enable a custom date and time.',
  },
  local: {
    id: 'policy.versions.local',
    defaultMessage: 'Effective date and time ({zone})',
    description: 'The time zone is the organization’s IANA identifier.',
  },
  invalid: {
    id: 'policy.versions.invalid',
    defaultMessage:
      'Choose a valid local time. Avoid skipped or repeated hours when the clocks change.',
    description: 'Invalid or ambiguous scheduled instant.',
  },
  adopt: {
    id: 'policy.versions.adopt',
    defaultMessage: 'Apply to existing productions',
    description: 'Select the productions that adopt a new policy.',
  },
  adoptHint: {
    id: 'policy.versions.adopt-hint',
    defaultMessage:
      'Only checked productions switch to this version on its effective date.',
    description: 'Adoption is opt-in for each existing production.',
  },
  undated: {
    id: 'policy.versions.undated',
    defaultMessage: 'No dates scheduled',
    description: 'Production has no event span.',
  },
  productionId: {
    id: 'policy.versions.production-id',
    defaultMessage: 'Production ID {id}',
    description: 'Distinguish productions that share a name and date range.',
  },
  periodMismatch: {
    id: 'policy.versions.period-mismatch',
    defaultMessage:
      'This production follows a different counting period, so the draft cannot be compared. Open Version history to compare recorded versions.',
    description: 'An older counting period still applies to this production.',
  },
  none: {
    id: 'policy.versions.none',
    defaultMessage: 'No eligible productions in this ensemble.',
    description: 'No matching active productions.',
  },
  stale: {
    id: 'policy.versions.stale',
    defaultMessage:
      'A production is no longer available. Reset to defaults and choose again.',
    description: 'An existing choice became invalid.',
  },
  preview: {
    id: 'policy.versions.preview',
    defaultMessage:
      'Previews use current attendance. They do not predict attendance on the effective date. Saving sends no messages.',
    description: 'Distinguish a preview from future activation.',
  },
  compare: {
    id: 'policy.versions.compare',
    defaultMessage: 'Compare version',
    description:
      'Compare a recorded version with the policy effective for the selected event.',
  },
  choose: {
    id: 'policy.versions.choose',
    defaultMessage: 'Choose a version',
    description: 'Empty option before selecting a recorded version.',
  },
  comparison: {
    id: 'policy.versions.comparison',
    defaultMessage: 'Compare a recorded version',
    description: 'Heading for a read-only comparison of recorded policies.',
  },
  compareHint: {
    id: 'policy.versions.compare-hint',
    defaultMessage:
      'See who would enter or leave each step if the selected version replaced the event’s effective policy. Each policy counts attendance in its own scope at the same instant. This ignores unsaved edits and sends no messages.',
    description:
      'Explain the direction, scope and read-only behavior of the comparison.',
  },
  periods: {
    id: 'policy.versions.periods',
    defaultMessage: '{before} → {after}',
    description: 'Counting periods of the effective and alternative versions.',
  },
  window: {
    id: 'policy.versions.window',
    defaultMessage: '{days, plural, one {Last # day} other {Last # days}}',
    description: 'Attendance period of a rolling policy.',
  },
  scopeChanged: {
    id: 'policy.versions.scope-changed',
    defaultMessage:
      'The saved counting period changed. Reload the policy and compare again.',
    description:
      'Effective event scope differs from the displayed ensemble scope.',
  },
  noSteps: {
    id: 'policy.versions.no-steps',
    defaultMessage: 'Neither policy has escalation steps.',
    description: 'Both ladders are empty.',
  },
  alternative: {
    id: 'policy.versions.alternative',
    defaultMessage: 'Alternative version',
    description: 'Select a version to compare with the effective policy.',
  },
  option: {
    id: 'policy.versions.option',
    defaultMessage: 'Version {number, number} · {name}',
    description: 'A recorded version number and the policy name.',
  },
  history: {
    id: 'policy.versions.history',
    defaultMessage: 'Version history',
    description: 'Read-only recorded versions.',
  },
  historyHint: {
    id: 'policy.versions.history-hint',
    defaultMessage:
      'Newest records first, including future changes. Individual productions may still follow earlier rules.',
    description: 'The list does not claim activation or adoption.',
  },
  empty: {
    id: 'policy.versions.empty',
    defaultMessage: 'No versions recorded by this time.',
    description: 'Empty policy history, including before a migrated baseline.',
  },
  revision: {
    id: 'policy.versions.revision',
    defaultMessage: 'Version {number, number}',
    description: 'Revision number of the policy.',
  },
  effective: {
    id: 'policy.versions.effective',
    defaultMessage: 'Effective {date}',
    description: 'Effective instant of a policy version.',
  },
  recorded: {
    id: 'policy.versions.recorded',
    defaultMessage: 'Recorded {date}',
    description: 'Time this version was recorded.',
  },
  baseline: {
    id: 'policy.versions.baseline',
    defaultMessage: 'Earlier history unavailable',
    description: 'Record preserved during the migration.',
  },
  saved: {
    id: 'policy.versions.saved',
    defaultMessage: 'Version saved. The editor shows the policy in effect now.',
    description: 'The new version may be scheduled or backdated.',
  },
  unchanged: {
    id: 'policy.versions.unchanged',
    defaultMessage: 'This version was already saved.',
    description: 'Repeated save of an existing change.',
  },
  initial: {
    id: 'policy.versions.initial',
    defaultMessage: 'For the first policy, choose a time no later than now.',
    description: 'Cannot schedule the first policy for the future.',
  },
  early: {
    id: 'policy.versions.early',
    defaultMessage:
      'Choose a date on or after the first recorded policy took effect.',
    description: 'An edit cannot predate the first policy.',
  },
});

export const versions: Record<keyof typeof messages, MessageDescriptor> =
  messages;

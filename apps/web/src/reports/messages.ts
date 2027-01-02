import { defineMessages, type MessageDescriptor } from 'react-intl';
const reportsMessages = defineMessages({
  title: {
    id: 'reports.title',
    defaultMessage: 'Reports',
    description: 'Navigation group.',
  },
  debrief: {
    id: 'reports.debrief',
    defaultMessage: 'Rehearsal debrief',
    description: 'Page and navigation title for past attendance.',
  },
  pre: {
    id: 'reports.pre',
    defaultMessage: 'Pre-rehearsal',
    description: 'Navigation to the upcoming rehearsal.',
  },
  preTitle: {
    id: 'reports.pre-title',
    defaultMessage: 'Pre-rehearsal dashboard',
    description: 'Page title for upcoming attendance.',
  },
  pipeline: {
    id: 'reports.pipeline',
    defaultMessage: 'Pipeline',
    description: 'Navigation to production transitions.',
  },
  pipelineTitle: {
    id: 'reports.pipeline-title',
    defaultMessage: 'Next-production pipeline',
    description: 'Page title for production transitions.',
  },
  event: {
    id: 'reports.event',
    defaultMessage: 'Event',
    description: 'Selector for counted events.',
  },
  selected: {
    id: 'reports.selected',
    defaultMessage: 'Selected event',
    description: 'A linked event outside the current period.',
  },
  eventOption: {
    id: 'reports.event-option',
    defaultMessage: '{date} · {title} · {production}',
    description: 'An event in its own time zone.',
  },
  eventStart: {
    id: 'reports.event-start',
    defaultMessage: '{date} · {zone}',
    description: 'Start in the event’s time zone.',
  },
  noPast: {
    id: 'reports.no-past',
    defaultMessage:
      'No counted events have ended yet. Schedule a production event with attendance tracking to see a debrief here.',
    description: 'No past events available.',
  },
  noUpcoming: {
    id: 'reports.no-upcoming',
    defaultMessage:
      'No upcoming rehearsals track attendance. Schedule a production event with attendance tracking to see the dashboard.',
    description: 'No upcoming events available.',
  },
  schedule: {
    id: 'reports.schedule',
    defaultMessage: 'View schedule',
    description: 'Open this organization’s schedule.',
  },
  section: {
    id: 'reports.section',
    defaultMessage: 'Section',
    description: 'Name column of a section breakdown.',
  },
  total: {
    id: 'reports.total',
    defaultMessage: 'Total',
    description: 'Footer for all sections.',
  },
  noPeople: {
    id: 'reports.no-people',
    defaultMessage: 'No one is expected for this event.',
    description: 'An event without an expected roster.',
  },
  nobody: {
    id: 'reports.nobody',
    defaultMessage: 'No one in this group.',
    description: 'An empty report list.',
  },
  bySection: {
    id: 'reports.by-section',
    defaultMessage: 'Attendance by section',
    description: 'Breakdown of actual attendance.',
  },
  expected: {
    id: 'reports.expected',
    defaultMessage: 'Expected by section',
    description: 'Breakdown of projected attendance.',
  },
  responses: {
    id: 'reports.responses',
    defaultMessage: 'Responses to review',
    description: 'Named pre-rehearsal lists.',
  },
  confirmed: {
    id: 'reports.confirmed',
    defaultMessage: 'Confirmed',
    description: 'Confirmed attendance, including partial and virtual.',
  },
  maybe: {
    id: 'reports.maybe',
    defaultMessage: 'Maybe',
    description: 'Tentative RSVP.',
  },
  absent: {
    id: 'reports.absent',
    defaultMessage: 'Absent',
    description: 'Not attending.',
  },
  excused: {
    id: 'reports.excused',
    defaultMessage: 'Excused',
    description: 'Excused from rehearsal.',
  },
  notMarked: {
    id: 'reports.not-marked',
    defaultMessage: 'Not marked',
    description: 'No response yet.',
  },
  partial: {
    id: 'reports.partial',
    defaultMessage: 'Partial',
    description: 'Attending part of rehearsal.',
  },
  virtual: {
    id: 'reports.virtual',
    defaultMessage: 'Virtual',
    description: 'Attending remotely.',
  },
  confirmedHint: {
    id: 'reports.confirmed-hint',
    defaultMessage: 'Confirmed includes partial and virtual attendance.',
    description: 'Which singers count as confirmed.',
  },
  absences: {
    id: 'reports.absences',
    defaultMessage: 'Absences',
    description: 'Debrief list of scored absences.',
  },
  noneAbsent: {
    id: 'reports.none-absent',
    defaultMessage: 'No scored absences for this event.',
    description: 'Empty scored list.',
  },
  awol: {
    id: 'reports.awol',
    defaultMessage: 'AWOL',
    description: 'Absence without a prior decline.',
  },
  marked: {
    id: 'reports.marked',
    defaultMessage: 'Marked',
    description: 'Absence with a prior decline.',
  },
  missing: {
    id: 'reports.missing',
    defaultMessage: 'Unmarked',
    description: 'Missing attendance record.',
  },
  missingHint: {
    id: 'reports.missing-hint',
    defaultMessage:
      'An expected singer with no attendance mark counts as absent after the event ends.',
    description: 'Unmarked absences in a completed event.',
  },
  ordinal: {
    id: 'reports.ordinal',
    defaultMessage:
      '{number, selectordinal, one {#st} two {#nd} few {#rd} other {#th}} absence',
    description: 'Running whole-number absence points.',
  },
  points: {
    id: 'reports.points',
    defaultMessage: '{points} points so far',
    description: 'Running fractional absence points.',
  },
  step: {
    id: 'reports.step',
    defaultMessage: 'Step {position, number}',
    description: 'Position in the escalation ladder.',
  },
  highestStep: {
    id: 'reports.highest-step',
    defaultMessage: 'Highest step ({position, number})',
    description: 'Final step in the configured attendance policy ladder.',
  },
  guidance: {
    id: 'reports.guidance',
    defaultMessage: 'Policy guidance',
    description: 'Plain-text instructions for reached steps.',
  },
  flags: {
    id: 'reports.flags',
    defaultMessage: 'Flagged attendance',
    description: 'Named lists by attendance value.',
  },
  unexpected: {
    id: 'reports.unexpected',
    defaultMessage: 'Marks outside the roster',
    description: 'Unexpected attendance records.',
  },
  production: {
    id: 'reports.production',
    defaultMessage: 'Production outlook',
    description: 'Roster and risk section of debrief.',
  },
  productionDates: {
    id: 'reports.production-dates',
    defaultMessage: '{from} – {to}',
    description: 'Production span in the event’s zone.',
  },
  scope: {
    id: 'reports.scope',
    defaultMessage:
      '{scope, select, production {Points for this production} season {Points for this season} other {Points over the last {days, plural, one {# day} other {# days}}}}',
    description: 'What interval the policy uses.',
  },
  weight: {
    id: 'reports.weight',
    defaultMessage: 'Event weight {weight}',
    description: 'Factor applied by attendance policy.',
  },
  onRoster: {
    id: 'reports.on-roster',
    defaultMessage: 'On roster',
    description: 'Current production roster total.',
  },
  risk: {
    id: 'reports.risk',
    defaultMessage: 'At risk',
    description: 'Singers meeting the threshold.',
  },
  riskNone: {
    id: 'reports.risk-none',
    defaultMessage: 'No one meets this threshold.',
    description: 'Empty at-risk list.',
  },
  riskUnset: {
    id: 'reports.risk-unset',
    defaultMessage: 'Set a threshold to see who may need a check-in.',
    description: 'An ensemble without a risk threshold.',
  },
  threshold: {
    id: 'reports.threshold',
    defaultMessage: 'At-risk threshold',
    description: 'Optional threshold in absence points.',
  },
  thresholdHint: {
    id: 'reports.threshold-hint',
    defaultMessage:
      'Enter a positive number with up to four digits and two decimal places.',
    description: 'Help for invalid point thresholds.',
  },
  projected: {
    id: 'reports.projected',
    defaultMessage: 'Count projected absences',
    description: 'Include projected points in the risk list.',
  },
  apply: {
    id: 'reports.apply',
    defaultMessage: 'Apply to this report',
    description: 'Use these settings for a single view.',
  },
  reset: {
    id: 'reports.reset',
    defaultMessage: 'Use policy settings',
    description: 'Clear local overrides.',
  },
  scores: {
    id: 'reports.scores',
    defaultMessage:
      '{soFar} so far · {total} with projections · {flagged, plural, one {# flagged mark} other {# flagged marks}}',
    description: 'Exact point totals and flagged mark count.',
  },
  candidates: {
    id: 'reports.candidates',
    defaultMessage: 'Candidates',
    description: 'Singers who have yet to confirm.',
  },
  current: {
    id: 'reports.current',
    defaultMessage: 'Current production',
    description: 'Current side of the production comparison.',
  },
  next: {
    id: 'reports.next',
    defaultMessage: 'Next production',
    description: 'Upcoming side of the production comparison.',
  },
  firstEvent: {
    id: 'reports.first-event',
    defaultMessage: 'First event',
    description: 'Date of the first event in a production.',
  },
  performance: {
    id: 'reports.performance',
    defaultMessage: 'Performance',
    description: 'Performance date in the pipeline.',
  },
  noProduction: {
    id: 'reports.no-production',
    defaultMessage: 'None scheduled',
    description: 'Absent current or next production.',
  },
  action: {
    id: 'reports.action',
    defaultMessage: 'Action needed',
    description: 'Group requiring attention.',
  },
  info: {
    id: 'reports.info',
    defaultMessage: 'For information',
    description: 'Group requiring no action.',
  },
  pipelineEmpty: {
    id: 'reports.pipeline-empty',
    defaultMessage:
      'No sections yet. Install the presets to compare the two rosters and see who needs a follow-up.',
    description: 'Empty pipeline for an administrator.',
  },
  pipelineAsk: {
    id: 'reports.pipeline-ask',
    defaultMessage:
      'No sections yet. Ask an administrator to install the pipeline presets.',
    description: 'Empty pipeline for a reader.',
  },
  pipelineInvalid: {
    id: 'reports.pipeline-invalid',
    defaultMessage:
      'A pipeline group can no longer be evaluated. Use {operation} to replace the section list with valid groups, then reload this page.',
    description: 'An administrator can repair the pipeline through the API.',
  },
  pipelineInvalidAsk: {
    id: 'reports.pipeline-invalid-ask',
    defaultMessage:
      'A pipeline group can no longer be evaluated. Ask an administrator to replace the affected sections with valid groups through the API.',
    description: 'How a reader can get help with an invalid pipeline group.',
  },
  install: {
    id: 'reports.install',
    defaultMessage: 'Install presets',
    description: 'Install any missing pipeline sections.',
  },
  up: {
    id: 'reports.up',
    defaultMessage: 'Move up',
    description: 'Move a section earlier in the pipeline.',
  },
  down: {
    id: 'reports.down',
    defaultMessage: 'Move down',
    description: 'Move a section later in the pipeline.',
  },
  upLabel: {
    id: 'reports.up-label',
    defaultMessage: 'Move up · {name}',
    description: 'Accessible move-up action for one group.',
  },
  downLabel: {
    id: 'reports.down-label',
    defaultMessage: 'Move down · {name}',
    description: 'Accessible move-down action for one group.',
  },
  updated: {
    id: 'reports.updated',
    defaultMessage: 'Pipeline updated.',
    description: 'Successful pipeline write.',
  },
});
export const reports: Record<keyof typeof reportsMessages, MessageDescriptor> =
  reportsMessages;

const policyMessages = defineMessages({
  previewHeading: {
    id: 'settings.attendance-policy.preview-heading',
    defaultMessage: 'Threshold impact',
    description: 'Heading for a read-only comparison.',
  },
  previewHint: {
    id: 'settings.attendance-policy.preview-hint',
    defaultMessage:
      'Compare absence points so far in the selected event’s current scope. This preview leaves your policy unchanged and sends no messages.',
    description: 'Scope and side effects of the current preview.',
  },
  preview: {
    id: 'settings.attendance-policy.preview',
    defaultMessage: 'Preview changes',
    description: 'Run a read-only comparison before saving.',
  },
  comparing: {
    id: 'settings.attendance-policy.comparing',
    defaultMessage: 'Comparing thresholds…',
    description: 'Announce the pending comparison.',
  },
  compared: {
    id: 'settings.attendance-policy.compared',
    defaultMessage: 'Compared on {date} · {zone}',
    description: 'The instant of the compared attendance facts.',
  },
  entered: {
    id: 'settings.attendance-policy.entered',
    defaultMessage: 'Entering · {count, number}',
    description: 'Count of people who would reach a step.',
  },
  exited: {
    id: 'settings.attendance-policy.exited',
    defaultMessage: 'Leaving · {count, number}',
    description: 'Count of people who would no longer reach a step.',
  },
  noStep: {
    id: 'settings.attendance-policy.no-step',
    defaultMessage: 'No step',
    description: 'The old or proposed ladder omits this step.',
  },
  thresholdChange: {
    id: 'settings.attendance-policy.threshold-change',
    defaultMessage: 'Absence points · {current} → {proposed}',
    description: 'Current and proposed thresholds for this step.',
  },
  noEvents: {
    id: 'settings.attendance-policy.no-events',
    defaultMessage: 'No past events track attendance for this ensemble.',
    description: 'No matching event can anchor this preview.',
  },
  scopeChanged: {
    id: 'settings.attendance-policy.scope-changed',
    defaultMessage:
      'Only threshold changes in the current scope can be previewed. Restore the saved scope and window, or reload the policy.',
    description: 'The scope or rolling period has changed.',
  },
  title: {
    id: 'settings.attendance-policy.title',
    defaultMessage: 'Attendance policy',
    description: 'Editor and navigation title.',
  },
  ensemble: {
    id: 'settings.attendance-policy.ensemble',
    defaultMessage: 'Ensemble',
    description: 'Ensemble whose policy is being edited.',
  },
  noEnsembles: {
    id: 'settings.attendance-policy.no-ensembles',
    defaultMessage: 'Add an ensemble before setting an attendance policy.',
    description: 'No ensemble is configured.',
  },
  new: {
    id: 'settings.attendance-policy.new',
    defaultMessage:
      'This ensemble has no policy yet. Start with a preset or create a ladder below.',
    description: 'No saved ladder.',
  },
  create: {
    id: 'settings.attendance-policy.create',
    defaultMessage: 'Create a ladder',
    description: 'Jump to the policy fields.',
  },
  preset: {
    id: 'settings.attendance-policy.preset',
    defaultMessage: 'Use the Cantori preset',
    description: 'Fill the editor without saving.',
  },
  presetReady: {
    id: 'settings.attendance-policy.preset-ready',
    defaultMessage: 'Preset loaded. Save to apply it to this ensemble.',
    description: 'Confirmation that only the local draft has changed.',
  },
  settings: {
    id: 'settings.attendance-policy.settings',
    defaultMessage: 'Counting rules',
    description: 'How to count absence points.',
  },
  name: {
    id: 'settings.attendance-policy.name',
    defaultMessage: 'Policy name',
    description: 'Name of this ensemble’s policy.',
  },
  scope: {
    id: 'settings.attendance-policy.scope',
    defaultMessage: 'Count points over',
    description: 'Period over which absence points accumulate.',
  },
  production: {
    id: 'settings.attendance-policy.production',
    defaultMessage: 'One production',
    description: 'Count by production.',
  },
  season: {
    id: 'settings.attendance-policy.season',
    defaultMessage: 'One season',
    description: 'Count by season.',
  },
  rollingWindow: {
    id: 'settings.attendance-policy.rolling-window',
    defaultMessage: 'Rolling window',
    description: 'Count over a fixed number of days.',
  },
  days: {
    id: 'settings.attendance-policy.days',
    defaultMessage: 'Window in days',
    description: 'Rolling window length.',
  },
  optional: {
    id: 'settings.attendance-policy.optional',
    defaultMessage: 'Leave blank to turn off the at-risk list.',
    description: 'The at-risk threshold can be empty.',
  },
  ladder: {
    id: 'settings.attendance-policy.ladder',
    defaultMessage: 'Escalation ladder',
    description: 'Steps in the attendance policy.',
  },
  instructions: {
    id: 'settings.attendance-policy.instructions',
    defaultMessage:
      'Add up to {max, number} steps in increasing order of absence points. Refer to roles in the guidance and leave out personal details.',
    description: 'How to write directory-safe guidance.',
  },
  stepName: {
    id: 'settings.attendance-policy.step-name',
    defaultMessage: 'Step name',
    description: 'Name of a single escalation step.',
  },
  points: {
    id: 'settings.attendance-policy.points',
    defaultMessage: 'Absence points',
    description: 'Threshold for an escalation step.',
  },
  guidance: {
    id: 'settings.attendance-policy.guidance',
    defaultMessage: 'Guidance',
    description: 'Plain-text instructions at this step.',
  },
  add: {
    id: 'settings.attendance-policy.add',
    defaultMessage: 'Add step',
    description: 'Append a new step.',
  },
  remove: {
    id: 'settings.attendance-policy.remove',
    defaultMessage: 'Remove step',
    description: 'Remove one step.',
  },
  removeLabel: {
    id: 'settings.attendance-policy.remove-label',
    defaultMessage: 'Remove step {position, number}',
    description: 'Accessible label for removing a specific step.',
  },
  save: {
    id: 'settings.attendance-policy.save',
    defaultMessage: 'Save policy',
    description: 'Persist the current ladder.',
  },
  saved: {
    id: 'settings.attendance-policy.saved',
    defaultMessage: 'Attendance policy saved.',
    description: 'Confirmation after a successful save.',
  },
  order: {
    id: 'settings.attendance-policy.order',
    defaultMessage: 'Enter more absence points than the previous step.',
    description: 'The server refused a decreasing or duplicate threshold.',
  },
  historical: {
    id: 'settings.attendance-policy.historical',
    defaultMessage:
      'This view shows whether a policy had been created by the selected date. Reports use the current policy to evaluate past attendance.',
    description:
      'Explain how the historical editor differs from the policy used for an evaluation.',
  },
});
export const policy: Record<keyof typeof policyMessages, MessageDescriptor> =
  policyMessages;

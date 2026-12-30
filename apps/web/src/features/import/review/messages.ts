import { defineMessages, type MessageDescriptor } from 'react-intl';

const messages = defineMessages({
  '0': {
    id: 'import.review.0',
    defaultMessage: 'Grid value 0',
    description: 'Import review field for 0.',
  },
  '1': {
    id: 'import.review.1',
    defaultMessage: 'Grid value 1',
    description: 'Import review field for 1.',
  },
  sections: {
    id: 'import.review.sections',
    defaultMessage: 'Review sections',
    description: 'Navigation with counts of pending decisions by screen.',
  },
  people: {
    id: 'import.review.people',
    defaultMessage: 'People',
    description: 'Review tab for identity and grid decisions.',
  },
  structure: {
    id: 'import.review.structure',
    defaultMessage: 'Structure',
    description: 'Review tab for sections, seasons and labels.',
  },
  schedule: {
    id: 'import.review.schedule',
    defaultMessage: 'Schedule',
    description: 'Review tab for productions and event settings.',
  },
  values: {
    id: 'import.review.values',
    defaultMessage: 'Values',
    description: 'Review tab for roster, audition and attendance values.',
  },
  peopleHelp: {
    id: 'import.review.people-help',
    defaultMessage:
      'Check the evidence before combining records. You can change a decision until you commit.',
    description: 'Identity review introduction.',
  },
  structureHelp: {
    id: 'import.review.structure-help',
    defaultMessage:
      'Check the section tree, season dates and how labels carry over.',
    description: 'Structure review introduction.',
  },
  scheduleHelp: {
    id: 'import.review.schedule-help',
    defaultMessage:
      'Review productions by date, then set event roles and attendance weights.',
    description: 'Schedule review introduction.',
  },
  valuesHelp: {
    id: 'import.review.values-help',
    defaultMessage:
      'Choose how source values appear on rosters, in attendance and at auditions.',
    description: 'Value review introduction.',
  },
  acceptAll: {
    id: 'import.review.accept-all',
    defaultMessage: 'Accept suggestions for all {count, number}',
    description: 'Accept defaults for pending items on this screen.',
  },
  accept: {
    id: 'import.review.accept',
    defaultMessage: 'Accept suggestion',
    description: 'Record an unfamiliar proposal as supplied.',
  },
  also: {
    id: 'import.review.also',
    defaultMessage: 'Also applied ({count, number})',
    description: 'Disclosure for optional review items.',
  },
  updating: {
    id: 'import.review.updating',
    defaultMessage: 'Updating…',
    description: 'Mapping after a review decision.',
  },
  progress: {
    id: 'import.review.progress',
    defaultMessage: '{done, number} of {total, number} decisions saved',
    description: 'Progress of a batch save.',
  },
  stale: {
    id: 'import.review.stale',
    defaultMessage:
      'The suggestions changed. Check the remaining decisions before accepting them.',
    description: 'The proposals changed before or between batches.',
  },
  staleItem: {
    id: 'import.review.stale-item',
    defaultMessage:
      'This item changed. Your update wasn’t saved. Check the latest details before trying again.',
    description: 'A proposal or saved answer changed before a save or reset.',
  },
  unconfirmed: {
    id: 'import.review.unconfirmed',
    defaultMessage:
      'We couldn’t confirm your session. Reload the page to check which decisions were saved.',
    description:
      'Review stops and hides proposals after a failed session check.',
  },
  empty: {
    id: 'import.review.empty',
    defaultMessage: 'Nothing to review here.',
    description: 'No items in this section or tab.',
  },
  changed: {
    id: 'import.review.changed',
    defaultMessage: 'Changed since last import',
    description: 'A previous answer can no longer be used.',
  },
  needs: {
    id: 'import.review.needs',
    defaultMessage: 'Needs a decision',
    description: 'Pending status and first People tab.',
  },
  firstPending: {
    id: 'import.review.first-pending',
    defaultMessage: 'Go to the first pending decision',
    description: 'Focus the first unanswered card in this People list.',
  },
  reset: {
    id: 'import.review.reset',
    defaultMessage: 'Reset to suggestion',
    description: 'Delete a stored decision.',
  },
  save: {
    id: 'import.review.save',
    defaultMessage: 'Save decision',
    description: 'Submit this card.',
  },
  invalid: {
    id: 'import.review.invalid',
    defaultMessage:
      'Check this choice for conflicts with other decisions and try again.',
    description: 'Rejected item with code invalid_value.',
  },
  invalidSeason: {
    id: 'import.review.invalid-season',
    defaultMessage:
      'Check the season name and dates. Seasons must have unique names and cannot overlap.',
    description: 'Invalid season.',
  },
  seasonConflict: {
    id: 'import.review.season-conflict',
    defaultMessage:
      'Your previous season “{name}” ({dates}) conflicts with another season. Review the suggestion below and save a unique name and dates that don’t overlap.',
    description:
      'The saved season conflicts with the current calendar. The fields show the proposed replacement.',
  },
  readonly: {
    id: 'import.review.readonly',
    defaultMessage: 'For information only',
    description: 'Review kind with no writable action.',
  },
  ready: {
    id: 'import.review.ready',
    defaultMessage: 'All decisions complete. Return to the import to commit.',
    description: 'Zero pending across all sections.',
  },
  notReady: {
    id: 'import.review.not-ready',
    defaultMessage:
      'Review is unavailable while this import is in its current state.',
    description: 'Run not awaiting review.',
  },
  unknown: {
    id: 'import.review.unknown',
    defaultMessage: 'Other mapping',
    description: 'Heading for a new review kind.',
  },
  email: {
    id: 'import.review.email',
    defaultMessage: 'Matched by email',
    description: 'People tab with email links.',
  },
  unmatched: {
    id: 'import.review.unmatched',
    defaultMessage: 'Not matched',
    description: 'People tab for creating, linking or skipping a person.',
  },
  grid: {
    id: 'import.review.grid',
    defaultMessage: 'Grid rows',
    description: 'People tab for assigning attendance rows.',
  },
  partial_name: {
    id: 'import.review.partial-name',
    defaultMessage: 'Middle names differ',
    description: 'Identity evidence for a partial match.',
  },
  name_email_mismatch: {
    id: 'import.review.name-email-mismatch',
    defaultMessage: 'Same name, different emails',
    description: 'Identity evidence for conflicting addresses.',
  },
  existing_entities: {
    id: 'import.review.existing-entities',
    defaultMessage: 'Two existing people',
    description: 'Identity evidence for distinct existing records.',
  },
  keepSeparate: {
    id: 'import.review.keep-separate',
    defaultMessage:
      'These records already belong to separate people. Confirm that they should stay separate.',
    description: 'Only a different-people decision is allowed here.',
  },
  matchingEmail: {
    id: 'import.review.matching-email',
    defaultMessage: 'Matching email',
    description: 'Identity evidence for an email match.',
  },
  shared: {
    id: 'import.review.shared',
    defaultMessage: 'Shared email',
    description: 'Identity evidence for an address shared on one source.',
  },
  same: {
    id: 'import.review.same',
    defaultMessage: 'Same person',
    description: 'Record a link.',
  },
  different: {
    id: 'import.review.different',
    defaultMessage: 'Different people',
    description: 'Keep two identities separate.',
  },
  create: {
    id: 'import.review.create',
    defaultMessage: 'Import',
    description: 'Import a new person.',
  },
  skip: {
    id: 'import.review.skip',
    defaultMessage: 'Skip',
    description: 'Omit a record.',
  },
  linkTo: {
    id: 'import.review.link-to',
    defaultMessage: 'Link to…',
    description: 'Show the picker for a person in this import.',
  },
  linkName: {
    id: 'import.review.link-name',
    defaultMessage: 'Link to {person}',
    description: 'Save a link to the named record.',
  },
  linkedTo: {
    id: 'import.review.linked-to',
    defaultMessage: 'Linked to {person}',
    description:
      'Saved link shown independently of the current search results.',
  },
  legacyPerson: {
    id: 'import.review.legacy-person',
    defaultMessage: 'Linking is unavailable in this older preview.',
    description: 'A proposal without a key cannot be linked.',
  },
  linkConflict: {
    id: 'import.review.link-conflict',
    defaultMessage:
      'The previous link could not be applied. Check the records and choose again.',
    description: 'A previously linked identity now requires review.',
  },
  invalidLink: {
    id: 'import.review.invalid-link',
    defaultMessage:
      'Check the latest matches. If another record links to this person, reset that link first.',
    description: 'A rejected decision for an unmatched record.',
  },
  personSearch: {
    id: 'import.review.person-search',
    defaultMessage: 'Search by name or email',
    description: 'Local search over eligible people in this import.',
  },
  peopleRange: {
    id: 'import.review.people-range',
    defaultMessage:
      '{count, plural, one {# match} other {{from, number}–{to, number} of #}}',
    description: 'Range of people shown in the picker.',
  },
  nextPeople: {
    id: 'import.review.next-people',
    defaultMessage: 'Next matches',
    description: 'Show the next page of matching people.',
  },
  previousPeople: {
    id: 'import.review.previous-people',
    defaultMessage: 'Previous matches',
    description: 'Show the previous page of matching people.',
  },
  peopleUnavailable: {
    id: 'import.review.people-unavailable',
    defaultMessage: 'We couldn’t load people for this import.',
    description: 'Import identity directory request failed.',
  },
  reloadPeople: {
    id: 'import.review.reload-people',
    defaultMessage: 'Try again',
    description: 'Reload eligible people.',
  },
  noEmail: {
    id: 'import.review.no-email',
    defaultMessage: 'No email',
    description: 'A record without any address.',
  },
  groupHelp: {
    id: 'import.review.group-help',
    defaultMessage:
      'Choose the same group for records that belong to one person. Already linked records move together.',
    description: 'How to partition records.',
  },
  groupNumber: {
    id: 'import.review.group-number',
    defaultMessage: 'Group {number, number}',
    description: 'Numbered partition option.',
  },
  linked: {
    id: 'import.review.linked',
    defaultMessage: 'Already linked',
    description: 'An inseparable set of existing records.',
  },
  gridSize: {
    id: 'import.review.grid-size',
    defaultMessage: '{count, plural, one {# entry} other {# entries}}',
    description: 'Cell count in an attendance row.',
  },
  gridConflict: {
    id: 'import.review.grid-conflict',
    defaultMessage: 'This row conflicts with another entry.',
    description: 'Conflicting grid assignment.',
  },
  gridLinked: {
    id: 'import.review.grid-linked',
    defaultMessage:
      'This row belongs to a known account. Assign it to that person or drop it.',
    description: 'A linked grid row can only be kept with its original person.',
  },
  noSuggestions: {
    id: 'import.review.no-suggestions',
    defaultMessage: 'No suggested matches.',
    description: 'No grid candidates matched the name on the source row.',
  },
  searchAllPeople: {
    id: 'import.review.search-all-people',
    defaultMessage: 'Search all people',
    description: 'Find a person in this import outside the grid suggestions.',
  },
  hideSearch: {
    id: 'import.review.hide-search',
    defaultMessage: 'Hide search',
    description: 'Close the person picker and return to the grid suggestions.',
  },
  assign: {
    id: 'import.review.assign',
    defaultMessage: 'Assign to…',
    description: 'Search for a cluster to assign a row to.',
  },
  assignName: {
    id: 'import.review.assign-name',
    defaultMessage: 'Assign to {person}',
    description: 'Assign an unlinked grid row to this person.',
  },
  assigned: {
    id: 'import.review.assigned',
    defaultMessage: 'Assigned to {person}',
    description:
      'Current grid assignment, including a previously saved source key.',
  },
  noMatches: {
    id: 'import.review.no-matches',
    defaultMessage: 'No matching people.',
    description: 'No people match this search.',
  },
  drop: {
    id: 'import.review.drop',
    defaultMessage: 'Drop',
    description: 'Do not import a value or row.',
  },
  no_account: {
    id: 'import.review.no-account',
    defaultMessage: 'No account',
    description: 'Reason for an unmatched grid row.',
  },
  ambiguous: {
    id: 'import.review.ambiguous',
    defaultMessage: 'More than one possible match',
    description: 'Reason for an ambiguous grid row.',
  },
  resolved: {
    id: 'import.review.resolved',
    defaultMessage: 'Account found',
    description: 'A resolved row with conflicts.',
  },
  first: {
    id: 'import.review.first',
    defaultMessage: 'The first address is primary.',
    description: 'Read-only email preview.',
  },
  tree: {
    id: 'import.review.tree',
    defaultMessage: 'Section preview',
    description: 'Live voice part tree.',
  },
  mappedTo: {
    id: 'import.review.mapped-to',
    defaultMessage: 'Source label',
    description: 'Label for an original source value.',
  },
  seasonTimeline: {
    id: 'import.review.season-timeline',
    defaultMessage: 'Season timeline',
    description: 'Ordered seasons.',
  },
  eventTypes: {
    id: 'import.review.event-types',
    defaultMessage: 'Event types',
    description: 'Mapping event types.',
  },
  productions: {
    id: 'import.review.productions',
    defaultMessage: 'Productions',
    description: 'Timeline of proposed productions.',
  },
  endSeason: {
    id: 'import.review.end-season',
    defaultMessage: 'End date falls in {season}',
    description:
      'Calendar context only. A production can be assigned to a different season.',
  },
  rules: {
    id: 'import.review.rules',
    defaultMessage: 'Weight rules',
    description: 'Title-based event weights.',
  },
  unplaced: {
    id: 'import.review.unplaced',
    defaultMessage: 'Standalone events',
    description: 'Events without a production.',
  },
  unplacedCount: {
    id: 'import.review.unplaced-count',
    defaultMessage:
      '{count, plural, one {# event has no production} other {# events have no production}}.',
    description: 'Read-only unplaced events notice.',
  },
  noEvents: {
    id: 'import.review.no-events',
    defaultMessage:
      'This preview includes the date range only. Individual events aren’t available here.',
    description: 'An older production proposal does not expose source events.',
  },
  noAssignedEvents: {
    id: 'import.review.no-assigned-events',
    defaultMessage: 'No events are assigned to this production.',
    description: 'The production has an empty event list.',
  },
  productionEvents: {
    id: 'import.review.production-events',
    defaultMessage:
      '{count, plural, one {# event} other {# events}} in this production',
    description: 'Accessible caption for a production’s event list.',
  },
  eventTitle: {
    id: 'import.review.event-title',
    defaultMessage: 'Event',
    description: 'Event title in the production preview.',
  },
  eventDate: {
    id: 'import.review.event-date',
    defaultMessage: 'Date',
    description: 'Event date in the production preview.',
  },
  eventType: {
    id: 'import.review.event-type',
    defaultMessage: 'Type',
    description: 'Mapped event type in the production preview.',
  },
  mondayColumn: {
    id: 'import.review.monday-column',
    defaultMessage: 'Monday column',
    description: 'Original board column supplying the production.',
  },
  eventCluster: {
    id: 'import.review.event-cluster',
    defaultMessage: 'ChoirGenius event cluster',
    description: 'Original group of events supplying the production.',
  },
  assignedSeason: {
    id: 'import.review.assigned-season',
    defaultMessage: 'Season {season}',
    description: 'Mapped production season, including board-year assignments.',
  },
  unknownType: {
    id: 'import.review.unknown-type',
    defaultMessage: 'Unknown event type',
    description: 'An event type missing a name.',
  },
  cycleHelp: {
    id: 'import.review.cycle-help',
    defaultMessage:
      'A one-off takes priority on its dates. Excluding a production lets the importer reassign its events.',
    description: 'Production controls.',
  },
  excluded: {
    id: 'import.review.excluded',
    defaultMessage: 'Excluded',
    description: 'An excluded production.',
  },
  auditionLabel: {
    id: 'import.review.audition-label',
    defaultMessage: 'Audition results',
    description: 'Mapping result labels.',
  },
  groupSeason: {
    id: 'import.review.group-season',
    defaultMessage: 'Audition seasons',
    description: 'Choose which season an audition group belongs to.',
  },
  customFields: {
    id: 'import.review.custom-fields',
    defaultMessage: 'Audition fields',
    description: 'Custom field mappings.',
  },
  statusLabel: {
    id: 'import.review.status-label',
    defaultMessage: 'Roster statuses',
    description: 'Mapping roster labels.',
  },
  partialOverride: {
    id: 'import.review.partial-override',
    defaultMessage: 'Performance roster override',
    description: 'Override the production roster for individual performances.',
  },
  partialOverrideHelp: {
    id: 'import.review.partial-override-help',
    defaultMessage:
      'Enter the exact Monday label for an on-roster status, including spaces. When this rule is enabled, singers with that label are off the roster only for performances in that production where their ChoirGenius forecast is 0.',
    description:
      'A forecast of zero overrides the matching roster status for one performance.',
  },
  rsvp: {
    id: 'import.review.rsvp',
    defaultMessage: 'RSVP values',
    description: 'RSVP grid value mapping.',
  },
  attendance: {
    id: 'import.review.attendance',
    defaultMessage: 'Attendance values',
    description: 'Attendance grid value mapping.',
  },
  leaveConflict: {
    id: 'import.review.leave-conflict',
    defaultMessage:
      'The import conflicts with your choir’s leave value “{name}”. To keep that setting, rename the imported value under {options}. Under {entries}, update any fields that use its old name, then save the decision.',
    description:
      'A local leave value conflicts with an imported attendance option. The options and entries placeholders name the two groups of fields below.',
  },
  skipped: {
    id: 'import.review.skipped',
    defaultMessage: 'Skipped entries',
    description: 'Read-only attendance counts.',
  },
  skippedCount: {
    id: 'import.review.skipped-count',
    defaultMessage:
      '{untracked, number} untracked · {cancelled, number} cancelled',
    description: 'Counts of skipped attendance entries.',
  },
  unparsed: {
    id: 'import.review.unparsed',
    defaultMessage: 'Choose a section for this label or leave it out.',
    description: 'Unrecognized voice part.',
  },
  conflict: {
    id: 'import.review.conflict',
    defaultMessage: 'Check this mapping against the other labels.',
    description: 'Conflicting mapping.',
  },
  badLabel: {
    id: 'import.review.bad-label',
    defaultMessage: 'Rename this label or drop it.',
    description: 'Invalid source name.',
  },
  chorusEmails: {
    id: 'import.review.chorus-emails',
    defaultMessage: 'Chorus emails',
    description: 'Board flag.',
  },
  socialEmails: {
    id: 'import.review.social-emails',
    defaultMessage: 'Social emails',
    description: 'Board flag.',
  },
  sectionLeader: {
    id: 'import.review.section-leader',
    defaultMessage: 'Section leader',
    description: 'Board flag.',
  },
  sectionCoordinator: {
    id: 'import.review.section-coordinator',
    defaultMessage: 'Section coordinator',
    description: 'Board flag.',
  },
  sameName: {
    id: 'import.review.same-name',
    defaultMessage: 'Same name',
    description: 'Identity evidence.',
  },
  group: {
    id: 'import.review.group',
    defaultMessage: 'Group',
    description: 'Review option for group.',
  },
  position: {
    id: 'import.review.position',
    defaultMessage: 'Position',
    description: 'Review option for position.',
  },
  section: {
    id: 'import.review.section',
    defaultMessage: 'Section',
    description: 'Review option for section.',
  },
  state: {
    id: 'import.review.state',
    defaultMessage: 'Roster state',
    description: 'Review option for state.',
  },
  none: {
    id: 'import.review.none',
    defaultMessage: 'Leave out',
    description: 'Review option for none.',
  },
  performance: {
    id: 'import.review.performance',
    defaultMessage: 'Performance',
    description: 'Review option for performance.',
  },
  rehearsal: {
    id: 'import.review.rehearsal',
    defaultMessage: 'Rehearsal',
    description: 'Review option for rehearsal.',
  },
  standalone: {
    id: 'import.review.standalone',
    defaultMessage: 'Standalone',
    description: 'Review option for standalone.',
  },
  cycle: {
    id: 'import.review.cycle',
    defaultMessage: 'Cycle',
    description: 'Review option for cycle.',
  },
  one_off: {
    id: 'import.review.one-off',
    defaultMessage: 'One-off',
    description: 'Review option for one off.',
  },
  inquiry: {
    id: 'import.review.inquiry',
    defaultMessage: 'Inquiry',
    description: 'Review option for inquiry.',
  },
  scheduled: {
    id: 'import.review.scheduled',
    defaultMessage: 'Scheduled',
    description: 'Review option for scheduled.',
  },
  auditioned: {
    id: 'import.review.auditioned',
    defaultMessage: 'Auditioned',
    description: 'Review option for auditioned.',
  },
  accepted: {
    id: 'import.review.accepted',
    defaultMessage: 'Accepted',
    description: 'Review option for accepted.',
  },
  waitlisted: {
    id: 'import.review.waitlisted',
    defaultMessage: 'Waitlisted',
    description: 'Review option for waitlisted.',
  },
  declined: {
    id: 'import.review.declined',
    defaultMessage: 'Declined',
    description: 'Review option for declined.',
  },
  withdrawn: {
    id: 'import.review.withdrawn',
    defaultMessage: 'Withdrawn',
    description: 'Review option for withdrawn.',
  },
  field: {
    id: 'import.review.field',
    defaultMessage: 'Custom field',
    description: 'Review option for field.',
  },
  candidate: {
    id: 'import.review.candidate',
    defaultMessage: 'Candidate',
    description: 'Review option for candidate.',
  },
  on_roster: {
    id: 'import.review.on-roster',
    defaultMessage: 'On roster',
    description: 'Review option for on roster.',
  },
  off_roster: {
    id: 'import.review.off-roster',
    defaultMessage: 'Off roster',
    description: 'Review option for off roster.',
  },
  yes: {
    id: 'import.review.yes',
    defaultMessage: 'Yes',
    description: 'Review option for yes.',
  },
  no: {
    id: 'import.review.no',
    defaultMessage: 'No',
    description: 'Review option for no.',
  },
  maybe: {
    id: 'import.review.maybe',
    defaultMessage: 'Maybe',
    description: 'Review option for maybe.',
  },
  partial: {
    id: 'import.review.partial',
    defaultMessage: 'Partial',
    description: 'Review option for partial.',
  },
  virtual: {
    id: 'import.review.virtual',
    defaultMessage: 'Virtual',
    description: 'Review option for virtual.',
  },
  present: {
    id: 'import.review.present',
    defaultMessage: 'Present',
    description: 'Review option for present.',
  },
  absent: {
    id: 'import.review.absent',
    defaultMessage: 'Absent',
    description: 'Review option for absent.',
  },
  excused: {
    id: 'import.review.excused',
    defaultMessage: 'Excused',
    description: 'Review option for excused.',
  },
  assignSeason: {
    id: 'import.review.assign-season',
    defaultMessage: 'Assign season',
    description: 'Review option for assignSeason.',
  },
  name: {
    id: 'import.review.name',
    defaultMessage: 'Name',
    description: 'Import review field for name.',
  },
  monthDay: {
    id: 'import.review.month-day',
    defaultMessage: 'Month and day (MM-DD)',
    description: 'Import review field for monthDay.',
  },
  startsOn: {
    id: 'import.review.starts-on',
    defaultMessage: 'Starts on',
    description: 'Import review field for startsOn.',
  },
  endsOn: {
    id: 'import.review.ends-on',
    defaultMessage: 'Ends on',
    description: 'Import review field for endsOn.',
  },
  parent: {
    id: 'import.review.parent',
    defaultMessage: 'Parent section (optional)',
    description: 'Import review field for parent.',
  },
  abbreviation: {
    id: 'import.review.abbreviation',
    defaultMessage: 'Abbreviation',
    description: 'Import review field for abbreviation.',
  },
  color: {
    id: 'import.review.color',
    defaultMessage: 'Color',
    description: 'Import review field for color.',
  },
  tracksAttendance: {
    id: 'import.review.tracks-attendance',
    defaultMessage: 'Track attendance',
    description: 'Import review field for tracksAttendance.',
  },
  defaultWeight: {
    id: 'import.review.default-weight',
    defaultMessage: 'Default weight',
    description: 'Import review field for defaultWeight.',
  },
  productionRole: {
    id: 'import.review.production-role',
    defaultMessage: 'Role',
    description: 'Import review field for productionRole.',
  },
  kind: {
    id: 'import.review.kind',
    defaultMessage: 'Production type',
    description: 'Import review field for kind.',
  },
  include: {
    id: 'import.review.include',
    defaultMessage: 'Include in import',
    description: 'Import review field for include.',
  },
  titleContains: {
    id: 'import.review.title-contains',
    defaultMessage: 'Title contains',
    description: 'Import review field for titleContains.',
  },
  weight: {
    id: 'import.review.weight',
    defaultMessage: 'Weight',
    description: 'Import review field for weight.',
  },
  category: {
    id: 'import.review.category',
    defaultMessage: 'Category',
    description: 'Import review field for category.',
  },
  seasonName: {
    id: 'import.review.season-name',
    defaultMessage: 'Season',
    description: 'Import review field for seasonName.',
  },
  label: {
    id: 'import.review.label',
    defaultMessage: 'Label',
    description: 'Import review field for label.',
  },
  website: {
    id: 'import.review.website',
    defaultMessage: 'Website',
    description: 'Import review field for website.',
  },
  heard_about: {
    id: 'import.review.heard-about',
    defaultMessage: 'How they heard about us',
    description: 'Import review field for heard about.',
  },
  enabled: {
    id: 'import.review.enabled',
    defaultMessage: 'Enabled',
    description: 'Import review field for enabled.',
  },
  defs: {
    id: 'import.review.defs',
    defaultMessage: 'Attendance options',
    description: 'Import review field for defs.',
  },
  sortOrder: {
    id: 'import.review.sort-order',
    defaultMessage: 'Display order',
    description: 'Import review field for sortOrder.',
  },
  credit: {
    id: 'import.review.credit',
    defaultMessage: 'Credit (leave blank to exclude)',
    description: 'Import review field for credit.',
  },
  flagInDebrief: {
    id: 'import.review.flag-in-debrief',
    defaultMessage: 'Flag in debrief',
    description: 'Import review field for flagInDebrief.',
  },
  map: {
    id: 'import.review.map',
    defaultMessage: 'Grid entries',
    description: 'Import review field for map.',
  },
  normal: {
    id: 'import.review.normal',
    defaultMessage: 'Normal weight',
    description: 'Import review field for normal.',
  },
  weighted: {
    id: 'import.review.weighted',
    defaultMessage: 'Higher weight',
    description: 'Import review field for weighted.',
  },
  action: {
    id: 'import.review.action',
    defaultMessage: 'Map to',
    description: 'Import review field for action.',
  },
  hex: {
    id: 'import.review.hex',
    defaultMessage: 'Hex code',
    description: 'Import review field for hex.',
  },
  swatch: {
    id: 'import.review.swatch',
    defaultMessage: 'Pick a color',
    description: 'Import review field for swatch.',
  },
  '0.5': {
    id: 'import.review.0-5',
    defaultMessage: 'Grid value 0.5',
    description: 'Import review field for 0.5.',
  },
  v: {
    id: 'import.review.v',
    defaultMessage: 'Grid value v',
    description: 'Import review field for v.',
  },
  remove: {
    id: 'import.review.remove',
    defaultMessage: 'Remove row',
    description: 'Import review field for remove.',
  },
  add: {
    id: 'import.review.add',
    defaultMessage: 'Add row',
    description: 'Import review field for add.',
  },
  others: {
    id: 'import.review.others',
    defaultMessage: 'Ensembles, labels and flags',
    description: 'Additional mappings in the structure review.',
  },
});
export const r: Record<keyof typeof messages, MessageDescriptor> = messages;

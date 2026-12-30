import { defineMessages, type MessageDescriptor } from 'react-intl';

const messages = defineMessages({
  title: {
    id: 'import.title',
    defaultMessage: 'Import',
    description: 'Administration navigation label.',
  },
  sources: {
    id: 'import.sources',
    defaultMessage: 'Import sources',
    description: 'Page for configuring a profile and connectors.',
  },
  history: {
    id: 'import.history',
    defaultMessage: 'Import history',
    description: 'Page listing imports in reverse chronological order.',
  },
  run: {
    id: 'import.run',
    defaultMessage: 'Import progress',
    description: 'Run page title.',
  },
  reviewTitle: {
    id: 'import.review-title',
    defaultMessage: 'Review import',
    description: 'Review overview heading.',
  },
  loading: {
    id: 'import.loading',
    defaultMessage: 'Loading import…',
    description: 'Spoken while waiting for the wizard.',
  },
  offline: {
    id: 'import.offline',
    defaultMessage: 'Couldn’t reach the server. Try again.',
    description: 'Import command failed at the network layer.',
  },
  live: {
    id: 'import.live',
    defaultMessage: 'Only an organization in evaluation can import data.',
    description: 'The server requires an evaluation organization.',
  },
  runActive: {
    id: 'import.run-active',
    defaultMessage:
      'Finish or cancel the current import before changing sources.',
    description: 'The profile is locked for a run.',
  },
  confirmMismatch: {
    id: 'import.confirm-mismatch',
    defaultMessage:
      'The name doesn’t match. Enter the exact organization slug.',
    description: 'Confirmation was rejected.',
  },
  nothingToReplay: {
    id: 'import.nothing-to-replay',
    defaultMessage: 'There’s no committed import data to replace.',
    description:
      'A wipe requires a successful import or a failed import with committed data.',
  },
  reviewPending: {
    id: 'import.review-pending',
    defaultMessage: 'Finish the pending decisions before committing.',
    description: 'The server refused a premature commit.',
  },
  cannotCancel: {
    id: 'import.cannot-cancel',
    defaultMessage: 'This import can no longer be cancelled.',
    description: 'The run has already started committing.',
  },
  credentialsMissing: {
    id: 'import.credentials-missing',
    defaultMessage:
      'Enter credentials for every source and check the connections.',
    description: 'A source has no saved credentials.',
  },
  disabled: {
    id: 'import.disabled',
    defaultMessage: 'This connector is unavailable for your organization.',
    description: 'The server does not allow this connector.',
  },
  hasRefs: {
    id: 'import.has-refs',
    defaultMessage:
      'This source can’t be removed because imported records refer to it.',
    description: 'Deletion blocked by external references.',
  },
  sourceChanged: {
    id: 'import.source-changed',
    defaultMessage:
      'The site changed. No credentials were saved. Reload the source and check the site before trying again.',
    description:
      'The configured destination changed while entering credentials.',
  },
  reloadSource: {
    id: 'import.reload-source',
    defaultMessage: 'Reload source',
    description: 'Fetch updated source settings after a site change.',
  },
  invalidConfig: {
    id: 'import.invalid-config',
    defaultMessage:
      'Check the source settings. A site with linked records or credentials can’t be changed.',
    description: 'Rejected source configuration.',
  },
  noSources: {
    id: 'import.no-sources',
    defaultMessage: 'Add at least one source before importing.',
    description: 'At least one source must be configured.',
  },
  preset: {
    id: 'import.preset',
    defaultMessage: 'Mapping preset',
    description: 'Legend for the import profile options.',
  },
  generic: {
    id: 'import.generic',
    defaultMessage: 'Generic',
    description: 'Default preset name.',
  },
  cantori: {
    id: 'import.cantori',
    defaultMessage: 'Cantori',
    description: 'Name of the specialized preset.',
  },
  genericHelp: {
    id: 'import.generic-help',
    defaultMessage: 'Use standard mappings for your choir.',
    description: 'Explanation of the generic preset.',
  },
  cantoriHelp: {
    id: 'import.cantori-help',
    defaultMessage: 'Use Cantori’s conventions for events and attendance.',
    description: 'Explanation of the Cantori preset.',
  },
  savePreset: {
    id: 'import.save-preset',
    defaultMessage: 'Save preset',
    description: 'Create or update the import profile.',
  },
  siteHelp: {
    id: 'import.site-help',
    defaultMessage:
      'Connect your site and choose how far back to import history.',
    description: 'What is needed for a site.',
  },
  workspaceHelp: {
    id: 'import.workspace-help',
    defaultMessage: 'Connect a workspace with your roster and audition boards.',
    description: 'What is needed for a board connector.',
  },
  addSource: {
    id: 'import.add-source',
    defaultMessage: 'Add {connector}',
    description: 'Configure the named connector.',
  },
  label: {
    id: 'import.label',
    defaultMessage: 'Source label',
    description: 'Short name for the source.',
  },
  site: {
    id: 'import.site',
    defaultMessage: 'Site URL',
    description: 'Tenant URL field.',
  },
  historyFrom: {
    id: 'import.history-from',
    defaultMessage: 'History start date',
    description: 'First day of source history.',
  },
  workspace: {
    id: 'import.workspace',
    defaultMessage: 'Workspace ID',
    description: 'Numeric board workspace identifier.',
  },
  invalidLabel: {
    id: 'import.invalid-label',
    defaultMessage: 'Enter a source label.',
    description: 'Source label is empty.',
  },
  invalidSite: {
    id: 'import.invalid-site',
    defaultMessage: 'Use a site address like https://example.choirgenius.com.',
    description: 'The site must be a single tenant origin.',
  },
  invalidDate: {
    id: 'import.invalid-date',
    defaultMessage: 'Enter a valid history start date.',
    description: 'Invalid source date.',
  },
  invalidWorkspace: {
    id: 'import.invalid-workspace',
    defaultMessage: 'Enter a valid workspace ID.',
    description: 'Invalid board workspace.',
  },
  save: {
    id: 'import.save',
    defaultMessage: 'Save changes',
    description: 'Update an existing source.',
  },
  continue: {
    id: 'import.continue',
    defaultMessage: 'Continue to credentials',
    description: 'Create a source before entering credentials.',
  },
  cancel: {
    id: 'import.cancel',
    defaultMessage: 'Cancel',
    description: 'Abandon the current action.',
  },
  username: {
    id: 'import.username',
    defaultMessage: 'Username',
    description: 'Site login field.',
  },
  password: {
    id: 'import.password',
    defaultMessage: 'Password',
    description: 'Site password field.',
  },
  token: {
    id: 'import.token',
    defaultMessage: 'API token',
    description: 'Workspace credential.',
  },
  invalidUsername: {
    id: 'import.invalid-username',
    defaultMessage: 'Check the username and try again.',
    description: 'Username rejected.',
  },
  invalidPassword: {
    id: 'import.invalid-password',
    defaultMessage: 'Check the password and try again.',
    description: 'Password rejected.',
  },
  invalidToken: {
    id: 'import.invalid-token',
    defaultMessage: 'Check the API token and try again.',
    description: 'Token rejected.',
  },
  saveCredentials: {
    id: 'import.save-credentials',
    defaultMessage: 'Save credentials',
    description: 'Send the credentials once and queue a connection check.',
  },
  enterCredentials: {
    id: 'import.enter-credentials',
    defaultMessage: 'Enter credentials',
    description: 'Open credential entry.',
  },
  replaceCredentials: {
    id: 'import.replace-credentials',
    defaultMessage: 'Replace credentials',
    description: 'Set new credentials for this source.',
  },
  saved: {
    id: 'import.saved',
    defaultMessage: 'Credentials saved',
    description: 'Only indicates whether credentials are present.',
  },
  missing: {
    id: 'import.missing',
    defaultMessage: 'No credentials saved',
    description: 'The source still needs credentials.',
  },
  connected: {
    id: 'import.connected',
    defaultMessage: 'Connected',
    description: 'Successful connection check.',
  },
  untested: {
    id: 'import.untested',
    defaultMessage: 'Untested',
    description: 'No result from the connection check yet.',
  },
  signInFailed: {
    id: 'import.sign-in-failed',
    defaultMessage: 'Sign-in failed',
    description: 'Connection check rejected credentials.',
  },
  unreachable: {
    id: 'import.unreachable',
    defaultMessage: 'Unreachable',
    description: 'Connection check could not reach the server.',
  },
  error: {
    id: 'import.error',
    defaultMessage: 'Error',
    description: 'Other connection check failure.',
  },
  lastFetched: {
    id: 'import.last-fetched',
    defaultMessage: 'Last fetched {time}',
    description: 'Date and time of the most recent successful fetch.',
  },
  neverFetched: {
    id: 'import.never-fetched',
    defaultMessage: 'Never fetched',
    description: 'The source has no fetch history.',
  },
  edit: {
    id: 'import.edit',
    defaultMessage: 'Edit',
    description: 'Open source settings.',
  },
  checking: {
    id: 'import.checking',
    defaultMessage: 'Checking connection…',
    description: 'Waiting for the queued connection check.',
  },
  check: {
    id: 'import.check',
    defaultMessage: 'Check connection',
    description: 'Queue a connection check.',
  },
  remove: {
    id: 'import.remove',
    defaultMessage: 'Remove',
    description: 'Delete this source.',
  },
  removeSource: {
    id: 'import.remove-source',
    defaultMessage: 'Remove {connector}?',
    description: 'Title of removal confirmation dialog.',
  },
  removeHelp: {
    id: 'import.remove-help',
    defaultMessage: 'This deletes the source settings and saved credentials.',
    description: 'Consequences of removing a source.',
  },
  connectFirst: {
    id: 'import.connect-first',
    defaultMessage: 'Save a preset and connect at least one source to start.',
    description: 'Why Start import is unavailable.',
  },
  start: {
    id: 'import.start',
    defaultMessage: 'Start import',
    description: 'Start the first import and pause for review.',
  },
  viewRun: {
    id: 'import.view-run',
    defaultMessage: 'View import',
    description: 'Open the progress page.',
  },
  replayHelp: {
    id: 'import.replay-help',
    defaultMessage:
      'To replace imported data, choose Wipe and re-import in Import history.',
    description: 'A previous import committed some or all of its data.',
  },
  noHistory: {
    id: 'import.no-history',
    defaultMessage:
      'No imports yet. Connect a source to start your first import.',
    description: 'Empty run list.',
  },
  more: {
    id: 'import.more',
    defaultMessage: 'Show older imports',
    description: 'Load more history entries.',
  },
  initial: {
    id: 'import.initial',
    defaultMessage: 'Initial import',
    description: 'Import mode for a new profile.',
  },
  replay: {
    id: 'import.replay',
    defaultMessage: 'Replay',
    description: 'Import mode using earlier decisions.',
  },
  started: {
    id: 'import.started',
    defaultMessage: 'Started {time}',
    description: 'Time an import began.',
  },
  finished: {
    id: 'import.finished',
    defaultMessage: 'Finished {time}',
    description: 'Time an import ended.',
  },
  wiped: {
    id: 'import.wiped',
    defaultMessage: 'Data wiped',
    description: 'This run completed its wipe.',
  },
  wipeRequested: {
    id: 'import.wipe-requested',
    defaultMessage: 'Wipe requested',
    description: 'Requested wipe has yet to occur.',
  },
  noWipe: {
    id: 'import.no-wipe',
    defaultMessage: 'No wipe',
    description: 'This run did not request a wipe.',
  },
  totals: {
    id: 'import.totals',
    defaultMessage:
      '{created, number} created · {updated, number} updated · {unchanged, number} unchanged',
    description: 'Changes across all record types for a past import.',
  },
  noCounts: {
    id: 'import.no-counts',
    defaultMessage: 'Couldn’t load record counts.',
    description: 'Unable to fetch the details of a past import.',
  },
  wipe: {
    id: 'import.wipe',
    defaultMessage: 'Wipe and re-import',
    description: 'Action and heading for a destructive replay.',
  },
  deleted: {
    id: 'import.deleted',
    defaultMessage:
      'At commit, Tactus deletes all imported data and other records, including manual changes and audit history for deleted records.',
    description: 'What a wipe removes.',
  },
  kept: {
    id: 'import.kept',
    defaultMessage:
      'Tactus keeps import settings and history, account-linked organization admins and their access, and settings marked for retention.',
    description: 'Exceptions to the purge.',
  },
  replayed: {
    id: 'import.replayed',
    defaultMessage:
      'Saved decisions are reused. If nothing needs review, the import commits automatically.',
    description: 'Replay and automatic commit behavior.',
  },
  permanent: {
    id: 'import.permanent',
    defaultMessage: 'This can’t be undone.',
    description: 'Irreversible action warning.',
  },
  typeSlug: {
    id: 'import.type-slug',
    defaultMessage: 'Type {slug} to confirm.',
    description: 'Label for exact typed confirmation.',
  },
  queued: {
    id: 'import.queued',
    defaultMessage: 'Queued',
    description: 'Run waiting for a worker.',
  },
  fetching: {
    id: 'import.fetching',
    defaultMessage: 'Fetching data',
    description: 'The worker is fetching source records.',
  },
  mapping: {
    id: 'import.mapping',
    defaultMessage: 'Mapping records',
    description: 'The worker is proposing changes.',
  },
  awaiting_review: {
    id: 'import.awaiting-review',
    defaultMessage: 'Awaiting review',
    description: 'The preview is available.',
  },
  committing: {
    id: 'import.committing',
    defaultMessage: 'Committing changes',
    description: 'The worker is applying changes.',
  },
  committed: {
    id: 'import.committed',
    defaultMessage: 'Import complete',
    description: 'The import was committed.',
  },
  failed: {
    id: 'import.failed',
    defaultMessage: 'Import failed',
    description: 'Terminal failure.',
  },
  cancelled: {
    id: 'import.cancelled',
    defaultMessage: 'Import cancelled',
    description: 'Terminal cancellation.',
  },
  fetch: {
    id: 'import.fetch',
    defaultMessage: 'Fetch',
    description: 'First step of an import.',
  },
  map: {
    id: 'import.map',
    defaultMessage: 'Map',
    description: 'Second step of an import.',
  },
  review: {
    id: 'import.review',
    defaultMessage: 'Review',
    description: 'Review step and link to review counts.',
  },
  commit: {
    id: 'import.commit',
    defaultMessage: 'Commit',
    description: 'Last step and action to apply changes.',
  },
  pendingCommit: {
    id: 'import.pending-commit',
    defaultMessage:
      'Commit ({count, plural, one {# pending item} other {# pending items}})',
    description: 'Commit is blocked by pending decisions.',
  },
  pending: {
    id: 'import.pending',
    defaultMessage:
      '{count, plural, =0 {No pending decisions} one {# pending decision} other {# pending decisions}}',
    description: 'Outstanding review work.',
  },
  done: {
    id: 'import.done',
    defaultMessage: '{done, number} of {total, number}',
    description: 'Progress for a phase with a known total.',
  },
  elapsed: {
    id: 'import.elapsed',
    defaultMessage: 'Elapsed {minutes, number} min {seconds, number} sec',
    description: 'Run duration.',
  },
  cancelRun: {
    id: 'import.cancel-run',
    defaultMessage: 'Cancel this import?',
    description: 'Confirm stopping the import.',
  },
  cancelHelp: {
    id: 'import.cancel-help',
    defaultMessage:
      'The import will stop. Your sources and saved decisions will be kept.',
    description: 'Effects of cancelling.',
  },
  keepRunning: {
    id: 'import.keep-running',
    defaultMessage: 'Keep running',
    description: 'Dismiss cancellation dialog.',
  },
  confirmCancel: {
    id: 'import.confirm-cancel',
    defaultMessage: 'Cancel import',
    description: 'Confirm cancellation.',
  },
  wipeManual: {
    id: 'import.wipe-manual',
    defaultMessage:
      'Choosing Commit permanently deletes this organization’s evaluation data, including manual changes.',
    description:
      'Warning before an admin manually commits a wipe and re-import.',
  },
  wipeAutomatic: {
    id: 'import.wipe-automatic',
    defaultMessage:
      'When no decisions remain, this import commits automatically and permanently deletes the organization’s evaluation data, including manual changes. Saving the last answer can trigger the wipe.',
    description: 'Warning when the final review decision can trigger a wipe.',
  },
  wipeInProgress: {
    id: 'import.wipe-in-progress',
    defaultMessage:
      'Committing this import permanently deletes this organization’s evaluation data, including manual changes.',
    description: 'Commit has begun but the wipe has not been confirmed yet.',
  },
  wipeSkipped: {
    id: 'import.wipe-skipped',
    defaultMessage:
      'This import ended before the wipe. It didn’t delete any evaluation data.',
    description: 'A replay failed or was cancelled before the wipe.',
  },
  wipeFinished: {
    id: 'import.wipe-finished',
    defaultMessage:
      'Tactus deleted this organization’s evaluation data on {time}.',
    description: 'Time of the completed wipe in the organization’s time zone.',
  },
  wipeFailed: {
    id: 'import.wipe-failed',
    defaultMessage:
      'The import failed after Tactus permanently deleted this organization’s evaluation data on {time}.',
    description: 'A later import failure cannot undo the completed wipe.',
  },
  alreadyWiped: {
    id: 'import.already-wiped',
    defaultMessage:
      'The wipe has finished. Tactus deleted the evaluation data on {time}. Review new decisions to complete this import.',
    description: 'Additional review after a wipe.',
  },
  browse: {
    id: 'import.browse',
    defaultMessage: 'Browse people',
    description: 'Link from a completed run to the directory.',
  },
  again: {
    id: 'import.again',
    defaultMessage: 'Start again',
    description: 'Return to sources after a failed or cancelled import.',
  },
  authFailed: {
    id: 'import.auth-failed',
    defaultMessage: 'Sign-in failed. Check the credentials for each source.',
    description: 'Authentication error during fetch.',
  },
  tryLater: {
    id: 'import.try-later',
    defaultMessage:
      'The source didn’t respond in time or is busy. Try again later.',
    description: 'Connection, timeout or rate limit error.',
  },
  unexpected: {
    id: 'import.unexpected',
    defaultMessage:
      '{choirgenius} or {monday} returned something we didn’t expect. Report it to support.',
    description: 'The connector could not parse the response.',
  },
  blocked: {
    id: 'import.blocked',
    defaultMessage: 'The site address was blocked. Check the source settings.',
    description: 'Unsafe address.',
  },
  tooLarge: {
    id: 'import.too-large',
    defaultMessage: 'The response was too large. Try a shorter history range.',
    description: 'Limit on connector responses.',
  },
  conflict: {
    id: 'import.conflict',
    defaultMessage:
      'The import couldn’t commit. Check the organization’s status and admin access before trying again.',
    description: 'A conflict while applying data.',
  },
  internal: {
    id: 'import.internal',
    defaultMessage:
      'Something went wrong during the import. Try again or contact support.',
    description: 'Unexpected worker error.',
  },
  results: {
    id: 'import.results',
    defaultMessage: 'Imported records',
    description: 'Final counts by record type.',
  },
  preview: {
    id: 'import.preview',
    defaultMessage: 'Proposed changes',
    description: 'Projected counts before commit.',
  },
  noPreview: {
    id: 'import.no-preview',
    defaultMessage: 'Record counts aren’t available for this preview.',
    description: 'No entity counts returned yet.',
  },
  noPlanned: {
    id: 'import.no-planned',
    defaultMessage: 'No records are planned for import.',
    description: 'The server returned an empty plan before commit.',
  },
  noRecords: {
    id: 'import.no-records',
    defaultMessage: 'No records were imported.',
    description: 'A successful run returned no entities.',
  },
  created: {
    id: 'import.created',
    defaultMessage: 'Created',
    description: 'Number of inserted records.',
  },
  updated: {
    id: 'import.updated',
    defaultMessage: 'Updated',
    description: 'Number of edited records.',
  },
  unchanged: {
    id: 'import.unchanged',
    defaultMessage: 'Unchanged',
    description: 'Number of unmodified records.',
  },
  needsDecision: {
    id: 'import.needs-decision',
    defaultMessage: 'Pending',
    description: 'Items requiring a decision.',
  },
  decided: {
    id: 'import.decided',
    defaultMessage: 'Decided',
    description: 'Items with a saved decision.',
  },
  suggested: {
    id: 'import.suggested',
    defaultMessage: 'Suggested',
    description: 'Items using the suggested decision.',
  },
  other: {
    id: 'import.other',
    defaultMessage: 'Other records',
    description: 'Fallback for new categories.',
  },
  people: {
    id: 'import.people',
    defaultMessage: 'People',
    description: 'Organization person records.',
  },
  ensembles: {
    id: 'import.ensembles',
    defaultMessage: 'Ensembles',
    description: 'Ensemble records.',
  },
  seasons: {
    id: 'import.seasons',
    defaultMessage: 'Seasons',
    description: 'Season records.',
  },
  sections: {
    id: 'import.sections',
    defaultMessage: 'Sections',
    description: 'Section records.',
  },
  groups: {
    id: 'import.groups',
    defaultMessage: 'Groups',
    description: 'Group records.',
  },
  positions: {
    id: 'import.positions',
    defaultMessage: 'Positions',
    description: 'Position records.',
  },
  assignments: {
    id: 'import.assignments',
    defaultMessage: 'Section assignments',
    description: 'Links between people and sections.',
  },
  memberships: {
    id: 'import.memberships',
    defaultMessage: 'Group memberships',
    description: 'Links between people and groups.',
  },
  holders: {
    id: 'import.holders',
    defaultMessage: 'Position holders',
    description: 'Links between people and positions.',
  },
  events: {
    id: 'import.events',
    defaultMessage: 'Events',
    description: 'Scheduled events, including those outside productions.',
  },
  auditionStages: {
    id: 'import.audition-stages',
    defaultMessage: 'Audition stages',
    description: 'Stages available in the audition process.',
  },
  customFields: {
    id: 'import.custom-fields',
    defaultMessage: 'Custom fields',
    description: 'Profile fields defined for audition applicants.',
  },
  auditions: {
    id: 'import.auditions',
    defaultMessage: 'Auditions',
    description: 'Individual audition records.',
  },
  rosterEntries: {
    id: 'import.roster-entries',
    defaultMessage: 'Roster entries',
    description: 'People’s roster statuses for productions.',
  },
  rosterOverrides: {
    id: 'import.roster-overrides',
    defaultMessage: 'Event roster overrides',
    description: 'Exceptions to production rosters for individual events.',
  },
  orgSettings: {
    id: 'import.org-settings',
    defaultMessage: 'Organization settings',
    description: 'Organization-wide settings affected by the import.',
  },
  attendancePolicies: {
    id: 'import.attendance-policies',
    defaultMessage: 'Attendance policies',
    description: 'Attendance policies for ensembles.',
  },
  rsvps: {
    id: 'import.rsvps',
    defaultMessage: 'RSVPs',
    description: 'People’s responses to event invitations.',
  },
  attendanceEntries: {
    id: 'import.attendance-entries',
    defaultMessage: 'Attendance entries',
    description: 'Individual attendance records for events.',
  },
  emailMatch: {
    id: 'import.email-match',
    defaultMessage: 'Email matches',
    description: 'People matched by email.',
  },
  sharedEmail: {
    id: 'import.shared-email',
    defaultMessage: 'Shared emails',
    description: 'Addresses shared by several people.',
  },
  link: {
    id: 'import.link',
    defaultMessage: 'Identity matches',
    description: 'Possible links between people.',
  },
  partition: {
    id: 'import.partition',
    defaultMessage: 'Combined records',
    description: 'People who may need to be split.',
  },
  unmatched: {
    id: 'import.unmatched',
    defaultMessage: 'Unmatched people',
    description: 'Source records without matches.',
  },
  emails: {
    id: 'import.emails',
    defaultMessage: 'Email addresses',
    description: 'Proposed contact emails.',
  },
  seasonStart: {
    id: 'import.season-start',
    defaultMessage: 'Season start dates',
    description: 'Review of season boundaries.',
  },
  voiceParts: {
    id: 'import.voice-parts',
    defaultMessage: 'Voice parts',
    description: 'Source voice part mappings.',
  },
  disagreement: {
    id: 'import.disagreement',
    defaultMessage: 'Section conflicts',
    description: 'Different sections for the same person.',
  },
  labels: {
    id: 'import.labels',
    defaultMessage: 'Labels',
    description: 'Source label mappings.',
  },
  subgroups: {
    id: 'import.subgroups',
    defaultMessage: 'Subgroups',
    description: 'Source subgroup mappings.',
  },
  flags: {
    id: 'import.flags',
    defaultMessage: 'Board flags',
    description: 'Board column mappings.',
  },
});

export const m: Record<keyof typeof messages, MessageDescriptor> = messages;

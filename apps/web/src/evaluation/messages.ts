import { defineMessages, type MessageDescriptor } from 'react-intl';

export const outbox = defineMessages({
  title: {
    id: 'evaluation.outbox.title',
    defaultMessage: 'Captured outbox',
    description:
      'Administrative navigation entry and captured mail list heading.',
  },
  message: {
    id: 'evaluation.outbox.message',
    defaultMessage: 'Captured message',
    description: 'Captured mail detail heading and navigation entry.',
  },
  hint: {
    id: 'evaluation.outbox.hint',
    defaultMessage:
      'Review mail held during evaluation and messages from replays. No messages are sent from this outbox.',
    description: 'Why messages appear in the evaluation outbox.',
  },
  travel: {
    id: 'evaluation.outbox.travel',
    defaultMessage:
      'The outbox shows all captures, even while you’re viewing the past.',
    description:
      'Explain why the outbox includes messages newer than the chosen time.',
  },
  empty: {
    id: 'evaluation.outbox.empty',
    defaultMessage: 'No captured messages yet.',
    description: 'Empty evaluation outbox.',
  },
  live: {
    id: 'evaluation.outbox.live',
    defaultMessage: 'This org is live. Only replays are captured.',
    description: 'Empty outbox for a live organization.',
  },
  filtered: {
    id: 'evaluation.outbox.filtered',
    defaultMessage: 'No messages match these filters.',
    description: 'Empty filtered outbox.',
  },
  clear: {
    id: 'evaluation.outbox.clear',
    defaultMessage: 'Clear filters',
    description: 'Return to all captured mail.',
  },
  captured: {
    id: 'evaluation.outbox.captured',
    defaultMessage: 'Captured',
    description:
      'Time at which the mail was captured, in the organization’s zone.',
  },
  origin: {
    id: 'evaluation.outbox.origin',
    defaultMessage: 'Origin',
    description: 'Message source filter and column.',
  },
  originId: {
    id: 'evaluation.outbox.origin-id',
    defaultMessage: 'Origin ID',
    description: 'Identifier of the source of a capture.',
  },
  all: {
    id: 'evaluation.outbox.all',
    defaultMessage: 'All origins',
    description: 'Unfiltered origin selector.',
  },
  report: {
    id: 'evaluation.outbox.report',
    defaultMessage: 'Report',
    description: 'A report generated this mail.',
  },
  reminder: {
    id: 'evaluation.outbox.reminder',
    defaultMessage: 'Reminder',
    description: 'A reminder generated this mail.',
  },
  list: {
    id: 'evaluation.outbox.list',
    defaultMessage: 'Mailing list',
    description: 'A mailing list generated this mail.',
  },
  notification: {
    id: 'evaluation.outbox.notification',
    defaultMessage: 'Notification',
    description: 'A notification generated this mail.',
  },
  reason: {
    id: 'evaluation.outbox.reason',
    defaultMessage: 'Reason',
    description: 'Why this email was captured.',
  },
  blocked: {
    id: 'evaluation.outbox.blocked',
    defaultMessage: 'Not allowlisted',
    description: 'Badge for mail to recipients outside the allowlist.',
  },
  replay: {
    id: 'evaluation.outbox.replay',
    defaultMessage: 'Replay as of {instant}',
    description: 'Badge for replay output with its pretend time.',
  },
  replays: {
    id: 'evaluation.outbox.replays',
    defaultMessage: 'Replays',
    description: 'Filter for replayed messages.',
  },
  subject: {
    id: 'evaluation.outbox.subject',
    defaultMessage: 'Subject',
    description: 'Subject line of the email.',
  },
  noSubject: {
    id: 'evaluation.outbox.no-subject',
    defaultMessage: '(No subject)',
    description: 'Link to captured mail with a blank subject.',
  },
  count: {
    id: 'evaluation.outbox.count',
    defaultMessage: 'Recipients',
    description: 'Number of intended recipients.',
  },
  more: {
    id: 'evaluation.outbox.more',
    defaultMessage: 'Load more',
    description: 'Fetch the next cursor page of older captured mail.',
  },
  loading: {
    id: 'evaluation.outbox.loading',
    defaultMessage: 'Loading…',
    description: 'Loading evaluation data.',
  },
  from: {
    id: 'evaluation.outbox.from',
    defaultMessage: 'From',
    description: 'Sender recorded on the message.',
  },
  reply: {
    id: 'evaluation.outbox.reply',
    defaultMessage: 'Reply-To',
    description: 'Reply addresses on this email.',
  },
  recipients: {
    id: 'evaluation.outbox.recipients',
    defaultMessage: 'Intended recipients',
    description: 'Delivery addresses held by the evaluation gate.',
  },
  headers: {
    id: 'evaluation.outbox.headers',
    defaultMessage: 'Headers',
    description: 'Additional mail header names and values.',
  },
  none: {
    id: 'evaluation.outbox.none',
    defaultMessage: 'None',
    description: 'Empty header list, address list or origin ID.',
  },
  text: {
    id: 'evaluation.outbox.text',
    defaultMessage: 'Text body',
    description: 'Plain text part of a captured message.',
  },
  source: {
    id: 'evaluation.outbox.source',
    defaultMessage: 'HTML source',
    description: 'Show the captured markup as text.',
  },
  notice: {
    id: 'evaluation.outbox.notice',
    defaultMessage: "Links in captured mail aren't clickable here.",
    description: 'Safety note for plain text and source.',
  },
  back: {
    id: 'evaluation.outbox.back',
    defaultMessage: 'Back to outbox',
    description: 'Return from a message to the outbox.',
  },
});

export const allowlist = defineMessages({
  title: {
    id: 'evaluation.allowlist.title',
    defaultMessage: 'Mail allowlist',
    description: 'Navigation entry and heading for evaluation mail recipients.',
  },
  hint: {
    id: 'evaluation.allowlist.hint',
    defaultMessage:
      'During evaluation, only these addresses receive mail. Other messages stay in the captured outbox.',
    description: 'Effect of editing the evaluation allowlist.',
  },
  live: {
    id: 'evaluation.allowlist.live',
    defaultMessage: 'This org is live; the allowlist has no effect.',
    description:
      'Live organizations send mail without consulting the evaluation allowlist.',
  },
  empty: {
    id: 'evaluation.allowlist.empty',
    defaultMessage: 'No addresses on the allowlist.',
    description: 'Empty allowlist.',
  },
  address: {
    id: 'evaluation.allowlist.address',
    defaultMessage: 'Email address',
    description: 'Address to allow during evaluation.',
  },
  note: {
    id: 'evaluation.allowlist.note',
    defaultMessage: 'Note (optional)',
    description: 'Allowlist address note, up to 200 characters.',
  },
  invalid: {
    id: 'evaluation.allowlist.invalid',
    defaultMessage: 'Enter a valid email address.',
    description: 'The server rejected the email address.',
  },
  add: {
    id: 'evaluation.allowlist.add',
    defaultMessage: 'Add address',
    description: 'Allow mail to this address.',
  },
  added: {
    id: 'evaluation.allowlist.added',
    defaultMessage: 'Added {instant}',
    description: 'When an address was added to the allowlist.',
  },
  already: {
    id: 'evaluation.allowlist.already',
    defaultMessage: 'Already on the allowlist',
    description: 'An add request returned the existing entry.',
  },
  remove: {
    id: 'evaluation.allowlist.remove',
    defaultMessage: 'Remove',
    description: 'Open the removal confirmation or confirm removal.',
  },
  confirm: {
    id: 'evaluation.allowlist.confirm',
    defaultMessage: 'Remove this address?',
    description: 'Confirm removal from the mail allowlist.',
  },
  cancel: {
    id: 'evaluation.allowlist.cancel',
    defaultMessage: 'Cancel',
    description: 'Keep the allowlist entry.',
  },
});

const replayMessages = defineMessages({
  open: {
    id: 'evaluation.replay.open',
    defaultMessage: 'Replay a run',
    description: 'Open the replay dialog and label it.',
  },
  hint: {
    id: 'evaluation.replay.hint',
    defaultMessage:
      'Use the current schedule or rule at a past time. All resulting mail stays in the outbox.',
    description:
      'Describe replay and reassure the administrator about delivery.',
  },
  history: {
    id: 'evaluation.replay.history',
    defaultMessage:
      'This list shows past schedules, names and statuses. Replay uses current settings. Deleted schedules can’t run. Mail stays in the outbox. For today’s list, exit time travel, reopen Replay a run and set the date and time there.',
    description:
      'Explain why historical report choices can differ from the current schedules used for replay.',
  },
  exit: {
    id: 'evaluation.replay.exit',
    defaultMessage: 'Exit time travel',
    description: 'Close the replay dialog and return to current schedules.',
  },
  kind: {
    id: 'evaluation.replay.kind',
    defaultMessage: 'Kind',
    description: 'Choose which type of scheduled run to replay.',
  },
  report: {
    id: 'evaluation.replay.report',
    defaultMessage: 'Report schedule',
    description: 'Choose a scheduled report as the replay target.',
  },
  reminder: {
    id: 'evaluation.replay.reminder',
    defaultMessage: 'Reminder rule',
    description: 'Choose a reminder as the replay target.',
  },
  target: {
    id: 'evaluation.replay.target',
    defaultMessage: 'Target',
    description: 'Choose the specific schedule or rule.',
  },
  choose: {
    id: 'evaluation.replay.choose',
    defaultMessage: 'Choose a target',
    description: 'No replay target selected.',
  },
  empty: {
    id: 'evaluation.replay.empty',
    defaultMessage: 'No targets available',
    description: 'There are no schedules or rules of this kind.',
  },
  inactive: {
    id: 'evaluation.replay.inactive',
    defaultMessage: '{name} (inactive)',
    description: 'An inactive target that can still be replayed.',
  },
  event: {
    id: 'evaluation.replay.event',
    defaultMessage: 'Event',
    description: 'Subject of an event-relative reminder.',
  },
  production: {
    id: 'evaluation.replay.production',
    defaultMessage: 'Production',
    description: 'Subject of a production-relative reminder.',
  },
  chooseSubject: {
    id: 'evaluation.replay.choose-subject',
    defaultMessage: 'Choose a subject',
    description: 'No reminder subject selected.',
  },
  noSubjects: {
    id: 'evaluation.replay.no-subjects',
    defaultMessage: 'No matching subjects',
    description: 'No events or productions available for the rule.',
  },
  eventLabel: {
    id: 'evaluation.replay.event-label',
    defaultMessage: '{title} · {instant}',
    description:
      'Identify an event by title and date in the organization’s zone.',
  },
  allDayLabel: {
    id: 'evaluation.replay.all-day-label',
    defaultMessage: '{title} · {dates} · All day',
    description:
      'Identify an all-day event by title and inclusive local dates.',
  },
  loadEvents: {
    id: 'evaluation.replay.load-events',
    defaultMessage: 'Load events',
    description: 'Check the chosen time again and load events near it.',
  },
  productionLabel: {
    id: 'evaluation.replay.production-label',
    defaultMessage: '{instant} · {title}',
    description:
      'Identify a production by the start date of its span in the organization’s zone, then its name.',
  },
  subjectId: {
    id: 'evaluation.replay.subject-id',
    defaultMessage: '{id} · {label}',
    description:
      'Distinguish subjects with identical labels by a stable part of their ID.',
  },
  submit: {
    id: 'evaluation.replay.submit',
    defaultMessage: 'Replay',
    description: 'Run the selected report or reminder at the chosen instant.',
  },
  close: {
    id: 'evaluation.replay.close',
    defaultMessage: 'Close',
    description: 'Close the replay dialog.',
  },
  captured: {
    id: 'evaluation.replay.captured',
    defaultMessage:
      '{count, plural, one {# message captured} other {# messages captured}}',
    description: 'Number of messages saved by a replay.',
  },
  none: {
    id: 'evaluation.replay.none',
    defaultMessage: 'Nothing would have been sent.',
    description: 'No messages resulted from replay.',
  },
  noAddress: {
    id: 'evaluation.replay.no-address',
    defaultMessage:
      '{count, plural, one {# recipient had no email address.} other {# recipients had no email address.}}',
    description: 'Missing addresses for the replay.',
  },
  leave: {
    id: 'evaluation.replay.leave',
    defaultMessage:
      '{count, plural, one {# recipient was on leave.} other {# recipients were on leave.}}',
    description: 'Recipients excluded due to leave.',
  },
  cap: {
    id: 'evaluation.replay.cap',
    defaultMessage:
      '{count, plural, one {# recipient reached the reminder limit.} other {# recipients reached the reminder limit.}}',
    description: 'Recipients excluded due to the reminder cap.',
  },
  show: {
    id: 'evaluation.replay.show',
    defaultMessage: 'Show them',
    description: 'Open captures for this replay target.',
  },
});
export const replay: Record<keyof typeof replayMessages, MessageDescriptor> =
  replayMessages;

import { defineMessages, type MessageDescriptor } from 'react-intl';
const messages = defineMessages({
  title: {
    id: 'schedule.title',
    defaultMessage: 'Schedule',
    description: 'Navigation and schedule heading.',
  },
  season: {
    id: 'schedule.season',
    defaultMessage: 'Season',
    description: 'Season chooser.',
  },
  productions: {
    id: 'schedule.productions',
    defaultMessage: 'Productions',
    description: 'Productions for this season.',
  },
  production: {
    id: 'schedule.production',
    defaultMessage: 'Production',
    description: 'Production link or page title.',
  },
  event: {
    id: 'schedule.event',
    defaultMessage: 'Event',
    description: 'Event page title.',
  },
  other: {
    id: 'schedule.other',
    defaultMessage: 'Other events',
    description: 'Events without a production.',
  },
  empty: {
    id: 'schedule.empty',
    defaultMessage: 'No seasons yet.',
    description: 'Organization has no seasons.',
  },
  emptyProductions: {
    id: 'schedule.empty-productions',
    defaultMessage: 'No productions this season.',
    description: 'Season without productions.',
  },
  emptyEvents: {
    id: 'schedule.empty-events',
    defaultMessage: 'No events.',
    description: 'Empty event list.',
  },
  loading: {
    id: 'schedule.loading',
    defaultMessage: 'Loading schedule…',
    description: 'Waiting for the schedule.',
  },
  state: {
    id: 'schedule.state',
    defaultMessage:
      '{state, select, proposed {Proposed} polling {Polling} confirmed {Confirmed} completed {Completed} cancelled {Cancelled} other {Unknown}}',
    description: 'Production state badge.',
  },
  count: {
    id: 'schedule.count',
    defaultMessage: '{count, plural, one {# event} other {# events}}',
    description: 'Events in this production, including cancellations.',
  },
  upcoming: {
    id: 'schedule.upcoming',
    defaultMessage: 'Upcoming',
    description: 'Events that start after the displayed instant.',
  },
  past: {
    id: 'schedule.past',
    defaultMessage: 'Past',
    description: 'Events that have already started.',
  },
  call: {
    id: 'schedule.call',
    defaultMessage: 'Call {time}',
    description: 'Time performers must arrive.',
  },
  allDay: {
    id: 'schedule.all-day',
    defaultMessage: 'All day',
    description: 'Event without an hourly schedule.',
  },
  viewer: {
    id: 'schedule.viewer',
    defaultMessage: '({time} your time)',
    description: 'Additional time in the viewer’s zone.',
  },
  period: {
    id: 'schedule.period',
    defaultMessage: '{from} – {to}',
    description: 'Range of dates or times.',
  },
  weight: {
    id: 'schedule.weight',
    defaultMessage: 'Counts {weight}×',
    description: 'Event attendance weight.',
  },
  performance: {
    id: 'schedule.performance',
    defaultMessage: 'Performance',
    description: 'The production anchor.',
  },
  status: {
    id: 'schedule.status',
    defaultMessage:
      '{status, select, tentative {Tentative} cancelled {Cancelled} other {Scheduled}}',
    description: 'Event status.',
  },
  changed: {
    id: 'schedule.changed',
    defaultMessage: 'Schedule changed {date}',
    description: 'Last change to event timing.',
  },
  when: {
    id: 'schedule.when',
    defaultMessage: 'When',
    description: 'Event date and time.',
  },
  where: {
    id: 'schedule.where',
    defaultMessage: 'Location',
    description: 'Event venue.',
  },
  type: {
    id: 'schedule.type',
    defaultMessage: 'Event type',
    description: 'Event type and attendance weight.',
  },
  visibility: {
    id: 'schedule.visibility',
    defaultMessage: 'Visibility',
    description: 'Public listing status.',
  },
  public: {
    id: 'schedule.public',
    defaultMessage:
      '{visible, select, true {Public} other {Organization only}}',
    description: 'Event listing audience.',
  },
});
export const schedule: Record<keyof typeof messages, MessageDescriptor> =
  messages;

import { defineMessages, type MessageDescriptor } from 'react-intl';
const messages = defineMessages({
  roster: {
    id: 'rosters.roster',
    defaultMessage: 'Roster',
    description: 'Production roster link.',
  },
  attendance: {
    id: 'rosters.attendance',
    defaultMessage: 'Attendance',
    description: 'Production attendance link and scroll region.',
  },
  rosterTitle: {
    id: 'rosters.roster-title',
    defaultMessage: '{production} roster',
    description: 'Heading of a production roster.',
  },
  attendanceTitle: {
    id: 'rosters.attendance-title',
    defaultMessage: '{production} attendance',
    description: 'Heading of a production attendance grid.',
  },
  noProductions: {
    id: 'rosters.none',
    defaultMessage: 'No visible productions.',
    description: 'No productions are visible to the viewer on this profile.',
  },
  summary: {
    id: 'rosters.summary',
    defaultMessage:
      '{on, number} on the roster · {candidates, plural, one {# candidate} other {# candidates}} · {off, number} off',
    description: 'Roster counts by category.',
  },
  changed: {
    id: 'rosters.changed',
    defaultMessage: '(section changed for this production)',
    description: 'Section override on this production.',
  },
  date: {
    id: 'rosters.date',
    defaultMessage: '{date} · {event}',
    description: 'Date and event name in a list of overrides.',
  },
  dash: {
    id: 'rosters.dash',
    defaultMessage: '—',
    description: 'Visible dash replacing attendance for a cancellation.',
  },
  different: {
    id: 'rosters.different',
    defaultMessage:
      'Different on {count, plural, one {# date} other {# dates}}',
    description: 'Event override disclosure.',
  },
  datesOnly: {
    id: 'rosters.dates-only',
    defaultMessage: 'Individual dates only',
    description: 'Person with overrides and no production entry.',
  },
  off: {
    id: 'rosters.off',
    defaultMessage: 'Off the roster ({count, number})',
    description: 'Collapsed list of people off the roster.',
  },
  unassigned: {
    id: 'rosters.unassigned',
    defaultMessage: 'No section',
    description: 'People without an effective section.',
  },
  caption: {
    id: 'rosters.caption',
    defaultMessage: '{production} as of {date}',
    description: 'Caption with observation date in the organization time zone.',
  },
  person: {
    id: 'rosters.person',
    defaultMessage: 'Name',
    description: 'Grid first column.',
  },
  legend: {
    id: 'rosters.legend',
    defaultMessage: 'Legend',
    description: 'Key to attendance values and RSVP markers.',
  },
  upcoming: {
    id: 'rosters.upcoming',
    defaultMessage: 'Upcoming events show RSVPs only.',
    description: 'Note during a production.',
  },
  leave: {
    id: 'rosters.leave',
    defaultMessage: '(leave)',
    description: 'Mark recorded for approved leave.',
  },
  unmarked: {
    id: 'rosters.unmarked',
    defaultMessage: 'Unmarked',
    description: 'Expected but not marked after an event ended.',
  },
  unmarkedExpected: {
    id: 'rosters.unmarked-expected',
    defaultMessage: 'Unmarked (expected at event start)',
    description:
      'Accessible attendance flag based on the roster when the event started.',
  },
  offAsOf: {
    id: 'rosters.off-as-of',
    defaultMessage: 'Off the roster as of {date}',
    description:
      'Roster status at the observation date and time for an event that has started.',
  },
  muted: {
    id: 'rosters.muted',
    defaultMessage: 'Not on the roster for this date',
    description: 'Off-roster cell for an upcoming event.',
  },
  cancelled: {
    id: 'rosters.cancelled',
    defaultMessage: 'No attendance: cancelled',
    description: 'Cancelled event cell.',
  },
  marker: {
    id: 'rosters.marker',
    defaultMessage:
      '{value, select, yes {Y} no {N} maybe {?} partial {P} virtual {V} other {}}',
    description: 'Abbreviated RSVP values in grid and legend.',
  },
  rsvp: {
    id: 'rosters.rsvp',
    defaultMessage:
      'RSVP {value, select, yes {yes} no {no} maybe {maybe} partial {partial} virtual {virtual} other {}}',
    description: 'Full RSVP value.',
  },
  cell: {
    id: 'rosters.cell',
    defaultMessage: '{name}, {event}: {details}',
    description: 'Accessible grid cell name with row and event headers.',
  },
});
export const rosters: Record<keyof typeof messages, MessageDescriptor> =
  messages;

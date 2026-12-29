import { defineMessages } from 'react-intl';

export const messages = defineMessages({
  open: {
    id: 'timetravel.open',
    defaultMessage: 'As of…',
    description: 'Open the time travel picker.',
  },
  change: {
    id: 'timetravel.change',
    defaultMessage: 'Change',
    description: 'Choose a different instant.',
  },
  exit: {
    id: 'timetravel.exit',
    defaultMessage: 'Exit',
    description: 'Return to live data.',
  },
  applying: {
    id: 'timetravel.applying',
    defaultMessage: 'Applying…',
    description: 'Waiting for the server to confirm the instant.',
  },
  unavailable: {
    id: 'timetravel.unavailable',
    defaultMessage:
      'We couldn’t load the selected time. Exit time travel to return to live data.',
    description: 'The membership request failed while viewing the past.',
  },
  mismatch: {
    id: 'timetravel.mismatch',
    defaultMessage:
      'The server did not confirm the selected time. Exit time travel to return to live data.',
    description: 'The response time was missing or unexpected.',
  },
  viewing: {
    id: 'timetravel.viewing',
    defaultMessage: 'Viewing {org} as of {instant} · Read-only',
    description: 'Confirmed historical view of the organization.',
  },
  entered: {
    id: 'timetravel.entered',
    defaultMessage: 'Time travel started. This view is read-only.',
    description: 'Announce entry into time travel.',
  },
  exited: {
    id: 'timetravel.exited',
    defaultMessage: 'Time travel ended. Showing live data.',
    description: 'Announce a return to live data.',
  },
  ended: {
    id: 'timetravel.ended',
    defaultMessage: 'Time travel ended: {reason}',
    description: 'Server refused the requested time.',
  },
  dismiss: {
    id: 'timetravel.dismiss',
    defaultMessage: 'Dismiss',
    description: 'Dismiss the reason time travel ended.',
  },
  locked: {
    id: 'timetravel.locked',
    defaultMessage: 'Exit time travel to make changes.',
    description: 'Why a command is unavailable.',
  },
  title: {
    id: 'timetravel.title',
    defaultMessage: 'View as of…',
    description: 'Time travel picker heading.',
  },
  zone: {
    id: 'timetravel.zone',
    defaultMessage: 'Choose a past date and time in {zone}.',
    description: 'Which zone the inputs use.',
  },
  date: {
    id: 'timetravel.date',
    defaultMessage: 'Date',
    description: 'Local date in the organization.',
  },
  time: {
    id: 'timetravel.time',
    defaultMessage: 'Time',
    description: 'Local time in the organization.',
  },
  invalid: {
    id: 'timetravel.invalid',
    defaultMessage: 'Enter a valid date and time.',
    description: 'Missing or invalid date or time.',
  },
  future: {
    id: 'timetravel.future',
    defaultMessage: 'Choose a time that isn’t in the future.',
    description: 'Time is later than the wall clock.',
  },
  early: {
    id: 'timetravel.early',
    defaultMessage: 'Choose a time on or after January 1, 1970 UTC.',
    description: 'Time is before the Unix epoch.',
  },
  cancel: {
    id: 'timetravel.cancel',
    defaultMessage: 'Cancel',
    description: 'Cancel choosing a time.',
  },
  submit: {
    id: 'timetravel.submit',
    defaultMessage: 'View',
    description: 'View the organization at this instant.',
  },
  local: {
    id: 'timetravel.local',
    defaultMessage: '{orgTime} ({viewerTime})',
    description:
      'Time in the organization followed by the viewer’s local time.',
  },
  zoned: {
    id: 'timetravel.zoned',
    defaultMessage: '{time} {zone}',
    description: 'Local date and time with its time zone.',
  },
});

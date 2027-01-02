import { defineMessages } from 'react-intl';

export const warning = defineMessages({
  title: {
    id: 'attendance.warning-title',
    defaultMessage: 'Attendance policy warning',
    description:
      'Heading for a warning before confirming an authorized change.',
  },
  explanation: {
    id: 'attendance.warning-explanation',
    defaultMessage:
      'Continuing records an override and notifies the leaders or administrators your choir selected.',
    description: 'Consequences of continuing after an attendance warning.',
  },
  cancel: {
    id: 'attendance.warning-cancel',
    defaultMessage: 'Cancel',
    description: 'Dismiss the warning without proceeding.',
  },
  proceed: {
    id: 'attendance.warning-continue',
    defaultMessage: 'Continue',
    description:
      'Proceed with the proposed change after reviewing the warning.',
  },
  busy: {
    id: 'attendance.warning-busy',
    defaultMessage: 'Checking this change…',
    description: 'The server is rechecking permissions and the warning.',
  },
  retry: {
    id: 'attendance.warning-retry',
    defaultMessage: 'Try again',
    description: 'Repeat the same operation after losing the response.',
  },
  uncertain: {
    id: 'attendance.warning-uncertain',
    defaultMessage:
      'We couldn’t confirm the result. Try again to check the same change.',
    description: 'A failed request may have reached the server.',
  },
  changed: {
    id: 'attendance.warning-changed',
    defaultMessage:
      'This change is no longer available. Close this warning and refresh the page.',
    description: 'Generic response when access or the proposal has changed.',
  },
  close: {
    id: 'attendance.warning-close',
    defaultMessage: 'Close',
    description: 'Dismiss the warning after an attempted change.',
  },
});

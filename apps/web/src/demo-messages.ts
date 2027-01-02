import { defineMessages, type MessageDescriptor } from 'react-intl';

const messages = defineMessages({
  fiction: {
    id: 'demo.fiction',
    defaultMessage: 'Fictional choir · Read-only demo',
    description: 'Persistent label on every walkthrough page.',
  },
  switch: {
    id: 'demo.switch',
    defaultMessage: 'View as',
    description: 'Accessible label for the persona navigation.',
  },
  member: {
    id: 'demo.member',
    defaultMessage: 'Member',
    description: 'Member persona.',
  },
  leader: {
    id: 'demo.leader',
    defaultMessage: 'Section leader',
    description: 'Section leader persona.',
  },
  admin: {
    id: 'demo.admin',
    defaultMessage: 'Admin',
    description: 'Administrator persona.',
  },
  memberHeading: {
    id: 'demo.member-heading',
    defaultMessage: 'Plan your next rehearsal',
    description: 'Member walkthrough heading.',
  },
  memberBody: {
    id: 'demo.member-body',
    defaultMessage:
      'Check the time and your reply. If your plans change, update your RSVP so your section leader can plan ahead.',
    description: 'How a member uses the rehearsal page.',
  },
  leaderHeading: {
    id: 'demo.leader-heading',
    defaultMessage: 'Check rehearsal replies',
    description: 'Section leader walkthrough heading.',
  },
  leaderBody: {
    id: 'demo.leader-body',
    defaultMessage:
      'Review the replies for this event. A partial RSVP means the singer expects to attend only part of the rehearsal.',
    description: 'How a leader interprets the reply counts.',
  },
  adminHeading: {
    id: 'demo.admin-heading',
    defaultMessage: 'Prepare a concert cycle',
    description: 'Administrator walkthrough heading.',
  },
  adminBody: {
    id: 'demo.admin-body',
    defaultMessage:
      'Start with a member import. Set up sections, create your first production, then invite members.',
    description: 'Onboarding sequence for administrators.',
  },
  rehearsal: {
    id: 'demo.rehearsal',
    defaultMessage: 'Next rehearsal',
    description: 'Featured event label.',
  },
  current: {
    id: 'demo.current',
    defaultMessage: 'Concert cycle',
    description: 'Production name label.',
  },
  season: {
    id: 'demo.season',
    defaultMessage: 'Season',
    description: 'Season label.',
  },
  answer: {
    id: 'demo.answer',
    defaultMessage: 'Your RSVP',
    description: 'Member response field.',
  },
  missing: {
    id: 'demo.missing',
    defaultMessage: 'No reply yet',
    description: 'No response from the demonstration member.',
  },
  yes: {
    id: 'demo.yes',
    defaultMessage: 'Yes',
    description: 'Affirmative RSVP.',
  },
  no: { id: 'demo.no', defaultMessage: 'No', description: 'Negative RSVP.' },
  partial: {
    id: 'demo.partial',
    defaultMessage: 'Partial',
    description: 'Partial RSVP.',
  },
  maybe: {
    id: 'demo.maybe',
    defaultMessage: 'Maybe',
    description: 'Possible attendance.',
  },
  virtual: {
    id: 'demo.virtual',
    defaultMessage: 'Virtual',
    description: 'Remote attendance.',
  },
  responses: {
    id: 'demo.responses',
    defaultMessage: '{count, plural, one {# reply} other {# replies}}',
    description: 'Total RSVP responses to a rehearsal.',
  },
  sections: {
    id: 'demo.sections',
    defaultMessage: 'Voice parts',
    description: 'Top-level sections of the featured ensemble.',
  },
  blocked: {
    id: 'demo.blocked',
    defaultMessage:
      'Changes are disabled in this demo. Switch views to follow the same rehearsal across roles.',
    description: 'Why the primary action is unavailable.',
  },
  edit: {
    id: 'demo.edit',
    defaultMessage: 'Update RSVP',
    description: 'Disabled member action.',
  },
  remind: {
    id: 'demo.remind',
    defaultMessage: 'Send reminder',
    description: 'Disabled leader action.',
  },
  invite: {
    id: 'demo.invite',
    defaultMessage: 'Invite members',
    description: 'Disabled admin action.',
  },
  help: {
    id: 'demo.help',
    defaultMessage: 'Where can I get help?',
    description: 'Expandable support guide.',
  },
  organizer: {
    id: 'demo.organizer',
    defaultMessage:
      'For rehearsal questions, contact your choir’s designated help person. Your choir can also confirm which email address to use for sign-in.',
    description: 'Member support guidance.',
  },
  code: {
    id: 'demo.code',
    defaultMessage:
      'If a sign-in code is missing, check your spam folder and the spelling of your address before requesting another code.',
    description: 'Common sign-in recovery steps.',
  },
  notfound: {
    id: 'demo.notfound',
    defaultMessage: 'This view is unavailable',
    description: 'Unknown walkthrough page heading.',
  },
  restart: {
    id: 'demo.restart',
    defaultMessage: 'Return to the member view',
    description: 'Recovery link on the missing page.',
  },
});

export const demoMessages: Record<keyof typeof messages, MessageDescriptor> =
  messages;

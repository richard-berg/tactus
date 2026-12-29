import { defineMessages, type MessageDescriptor } from 'react-intl';

const messages = defineMessages({
  title: {
    id: 'people.title',
    defaultMessage: 'People',
    description: 'Directory heading and navigation label.',
  },
  count: {
    id: 'people.count',
    defaultMessage: '{count, plural, one {# person} other {# people}}',
    description: 'Number of people matching directory filters.',
  },
  search: {
    id: 'people.search',
    defaultMessage: 'Search by name',
    description: 'Name search label.',
  },
  section: {
    id: 'people.section',
    defaultMessage: 'Section',
    description: 'Directory section filter label.',
  },
  all: {
    id: 'people.all',
    defaultMessage: 'All sections',
    description: 'Unfiltered section option.',
  },
  child: {
    id: 'people.child',
    defaultMessage: '{parent}: {child}',
    description: 'A section and its subdivision.',
  },
  show: {
    id: 'people.show',
    defaultMessage: 'Show',
    description: 'Scope of the directory.',
  },
  current: {
    id: 'people.current',
    defaultMessage: 'People in a section now',
    description:
      'Directory default excluding people without a current assignment.',
  },
  everyone: {
    id: 'people.everyone',
    defaultMessage: 'Everyone',
    description: 'Include people without a current section.',
  },
  loading: {
    id: 'people.loading',
    defaultMessage: 'Loading people… {loaded, number}',
    description: 'Number of people loaded so far.',
  },
  empty: {
    id: 'people.empty',
    defaultMessage: 'No people match these filters.',
    description: 'No results in the directory.',
  },
  profile: {
    id: 'people.profile',
    defaultMessage: 'Profile',
    description: 'Person page title before loading.',
  },
  loadingProfile: {
    id: 'people.loading-profile',
    defaultMessage: 'Loading profile…',
    description: 'Waiting for a person.',
  },
  contact: {
    id: 'people.contact',
    defaultMessage: 'Contact',
    description: 'Heading of admin-only contact information.',
  },
  email: {
    id: 'people.email',
    defaultMessage: 'Email · {value}',
    description: 'Email address of the person.',
  },
  phone: {
    id: 'people.phone',
    defaultMessage: 'Phone · {value}',
    description: 'Phone number of the person.',
  },
  address: {
    id: 'people.address',
    defaultMessage: 'Address {value}',
    description: 'Postal address on separate lines.',
  },
  birthday: {
    id: 'people.birthday',
    defaultMessage: 'Birthday · {date}',
    description: 'Month and day of birth.',
  },
  noContact: {
    id: 'people.no-contact',
    defaultMessage: 'No contact details',
    description: 'No contact information recorded.',
  },
  history: {
    id: 'people.history',
    defaultMessage: 'Sections over time',
    description: 'Section history heading.',
  },
  noHistory: {
    id: 'people.no-history',
    defaultMessage: 'No section history',
    description: 'Person has no past or present sections.',
  },
  noSection: {
    id: 'people.no-section',
    defaultMessage: 'No current section',
    description: 'No active section assignment.',
  },
  groups: {
    id: 'people.groups',
    defaultMessage: 'Groups',
    description: 'Current groups heading.',
  },
  noGroups: {
    id: 'people.no-groups',
    defaultMessage: 'No groups',
    description: 'No current group memberships.',
  },
  positions: {
    id: 'people.positions',
    defaultMessage: 'Positions',
    description: 'Current positions heading.',
  },
  noPositions: {
    id: 'people.no-positions',
    defaultMessage: 'No positions',
    description: 'No current positions.',
  },
  since: {
    id: 'people.since',
    defaultMessage: 'Since {date}',
    description: 'Start date of a current position or membership.',
  },
  period: {
    id: 'people.period',
    defaultMessage: 'From {from} to {to}',
    description: 'Closed section history range.',
  },
  open: {
    id: 'people.open',
    defaultMessage: '{from} – now',
    description: 'Section continuing at the displayed instant.',
  },
});

export const people: Record<keyof typeof messages, MessageDescriptor> =
  messages;

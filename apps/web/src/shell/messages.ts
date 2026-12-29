import { defineMessages } from 'react-intl';

export const messages = defineMessages({
  product: {
    id: 'shell.product',
    defaultMessage: 'Tactus',
    description: 'Product name and home link.',
  },
  title: {
    id: 'shell.title',
    defaultMessage: '{page} · {org} · Tactus',
    description: 'Browser tab title inside an organization.',
  },
  globalTitle: {
    id: 'shell.global-title',
    defaultMessage: '{page} · Tactus',
    description: 'Browser tab title outside an organization.',
  },
  choose: {
    id: 'org.choose',
    defaultMessage: 'Choose an organization',
    description: 'Organization picker heading.',
  },
  empty: {
    id: 'org.empty',
    defaultMessage: 'No organizations',
    description: 'Heading when no organization is accessible.',
  },
  emptyHint: {
    id: 'org.empty-hint',
    defaultMessage:
      'This account doesn’t have access to any organizations. Try signing in with another email address.',
    description: 'Advice when the organization list is empty.',
  },
  missing: {
    id: 'org.missing',
    defaultMessage: "We couldn't find that organization",
    description: 'Unknown or inaccessible organization.',
  },
  home: {
    id: 'org.home',
    defaultMessage: 'Go to the home page',
    description: 'Return from a missing organization.',
  },
  denied: {
    id: 'org.denied',
    defaultMessage: "You don't have access to this page",
    description: 'Page requires an unavailable capability.',
  },
  back: {
    id: 'org.back',
    defaultMessage: 'Go to overview',
    description: 'Link after a permission refusal.',
  },
  overview: {
    id: 'org.overview',
    defaultMessage: 'Overview',
    description: 'Navigation label and browser page name.',
  },
  date: {
    id: 'org.date',
    defaultMessage: 'Today, {date}',
    description: 'Today in the organization’s time zone.',
  },
  evaluation: {
    id: 'org.evaluation',
    defaultMessage: 'Evaluation',
    description: 'Organization status badge.',
  },
  live: {
    id: 'org.live',
    defaultMessage: 'Live',
    description: 'Organization status badge.',
  },
  evaluating: {
    id: 'org.evaluating',
    defaultMessage:
      'This is an evaluation organization. Email is only sent to addresses on its allowlist. Everything else is kept in the outbox.',
    description: 'Evaluation mail restrictions.',
  },
  active: {
    id: 'org.active',
    defaultMessage:
      'This organization is live and can send email to its members.',
    description: 'Live organization status.',
  },
  main: {
    id: 'shell.main',
    defaultMessage: 'Main',
    description: 'Navigation landmark.',
  },
  menu: {
    id: 'shell.menu',
    defaultMessage: 'Menu',
    description: 'Toggle navigation on small screens.',
  },
  admin: {
    id: 'shell.admin',
    defaultMessage: 'Administration',
    description: 'Group heading for administrative links.',
  },
  notices: {
    id: 'shell.notices',
    defaultMessage: 'Notices',
    description: 'Region for organization notices.',
  },
});

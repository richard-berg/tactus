// A problem is localized from its `type`, never from `title` or `detail` (ADR-003).
import type { Problem } from '@tactus/api-client';
import { defineMessages, type MessageDescriptor } from 'react-intl';

/** One per slug in apps/api/src/problems.ts. */
const messages = defineMessages({
  'passkey-failed': {
    id: 'problem.passkey-failed',
    defaultMessage: 'Passkey sign-in failed. Try again or use an email code.',
    description: 'Passkey verification failed.',
  },
  'malformed-request': {
    id: 'problem.malformed-request',
    defaultMessage: 'The server couldn’t read that request.',
    description: 'API problem: the request was malformed.',
  },
  forbidden: {
    id: 'problem.forbidden',
    defaultMessage: 'You don’t have permission to do that.',
    description: 'API problem: not allowed.',
  },
  'not-found': {
    id: 'problem.not-found',
    defaultMessage: 'We couldn’t find that.',
    description: 'API problem: the thing asked for doesn’t exist.',
  },
  'payload-too-large': {
    id: 'problem.payload-too-large',
    defaultMessage: 'That’s too big to send.',
    description: 'API problem: the request or file was too large.',
  },
  'unsupported-media-type': {
    id: 'problem.unsupported-media-type',
    defaultMessage: 'The server can’t accept that kind of file.',
    description: 'API problem: unsupported content type.',
  },
  'validation-failed': {
    id: 'problem.validation-failed',
    defaultMessage: 'Some of what you entered isn’t valid.',
    description: 'API problem: input failed validation.',
  },
  'command-rejected': {
    id: 'problem.command-rejected',
    defaultMessage: 'That change isn’t allowed right now.',
    description: 'API problem: a rule refused the change.',
  },
  'time-travel-read-only': {
    id: 'problem.time-travel-read-only',
    defaultMessage:
      'You can’t make changes while viewing the past. Return to today first.',
    description: 'API problem: a write while viewing an earlier date.',
  },
  'rate-limited': {
    id: 'problem.rate-limited',
    defaultMessage:
      'Too many attempts. Try again in {minutes, plural, one {# minute} other {# minutes}}.',
    description: 'API problem: minimum wait before the next sign-in attempt.',
  },
  'internal-error': {
    id: 'problem.internal-error',
    defaultMessage: 'Something went wrong on our side.',
    description: 'API problem: an unexpected server error.',
  },
  unknown: {
    id: 'problem.unknown',
    defaultMessage: 'Something went wrong.',
    description: 'API problem of a type this app doesn’t know.',
  },
});

const rejected = defineMessages({
  mail_allowlist_full: {
    id: 'evaluation.allowlist.full',
    defaultMessage: 'The allowlist is full (50 addresses)',
    description: 'The server refused a new allowlist entry.',
  },
  replay_subject_required: {
    id: 'evaluation.replay.subject-required',
    defaultMessage: 'Choose an event or a production for this reminder.',
    description: 'A relative reminder requires a subject.',
  },
  replay_subject_not_allowed: {
    id: 'evaluation.replay.subject-not-allowed',
    defaultMessage: 'This reminder doesn’t take a subject.',
    description: 'A recurring reminder cannot take a subject.',
  },
  replay_subject_type_mismatch: {
    id: 'evaluation.replay.subject-type-mismatch',
    defaultMessage: 'Choose the right type of subject for this reminder.',
    description: 'The subject type does not match the reminder trigger.',
  },
});

function isKnown(slug: string): slug is keyof typeof messages {
  return Object.hasOwn(messages, slug);
}

export function problemMessage(problem: Problem): MessageDescriptor {
  const slug = problem.type.slice(problem.type.lastIndexOf('/') + 1);
  if (
    slug === 'command-rejected' &&
    typeof problem.code === 'string' &&
    Object.hasOwn(rejected, problem.code)
  )
    return rejected[problem.code as keyof typeof rejected];
  return messages[isKnown(slug) ? slug : 'unknown'];
}

/** The API returns Retry-After in seconds. Never promise a shorter wait. */
export function retryMinutes(retryAfter: string | null | undefined): number {
  const seconds = Number(retryAfter);
  return Number.isSafeInteger(seconds) && seconds > 0
    ? Math.ceil(seconds / 60)
    : 1;
}

import { defineMessages } from 'react-intl';

export const messages = defineMessages({
  title: {
    id: 'auth.title',
    defaultMessage: 'Sign in',
    description: 'Email step heading and code submit button.',
  },
  intro: {
    id: 'auth.intro',
    defaultMessage: "Enter your email address. We'll send you a 6-digit code.",
    description: 'Email step instructions.',
  },
  email: {
    id: 'auth.email',
    defaultMessage: 'Email address',
    description: 'Email field label.',
  },
  send: {
    id: 'auth.send',
    defaultMessage: 'Send code',
    description: 'Request a sign-in code.',
  },
  sending: {
    id: 'auth.sending',
    defaultMessage: 'Sending…',
    description: 'Waiting for the sign-in email.',
  },
  check: {
    id: 'auth.check',
    defaultMessage: 'Check your email.',
    description: 'Code step heading.',
  },
  sent: {
    id: 'auth.sent',
    defaultMessage: 'We sent a 6-digit code to {email}.',
    description: 'The address entered on the previous step.',
  },
  code: {
    id: 'auth.code',
    defaultMessage: '6-digit code',
    description: 'Code field label.',
  },
  hint: {
    id: 'auth.hint',
    defaultMessage:
      "The code expires in 10 minutes. Can't find it? Check your spam folder.",
    description: 'When to request a new code.',
  },
  verifying: {
    id: 'auth.verifying',
    defaultMessage: 'Signing in…',
    description: 'Waiting for the code check.',
  },
  resend: {
    id: 'auth.resend',
    defaultMessage: 'Send a new code',
    description: 'Request a replacement code.',
  },
  different: {
    id: 'auth.different',
    defaultMessage: 'Use a different email',
    description: 'Return to the email step.',
  },
  invalid: {
    id: 'auth.invalid',
    defaultMessage: "That code didn't work. Check it, or send a new code.",
    description: 'The code was incorrect or expired.',
  },
  offline: {
    id: 'auth.offline',
    defaultMessage: 'We can’t reach the server right now. Try again.',
    description: 'Network error without a response.',
  },
  signout: {
    id: 'auth.signout',
    defaultMessage: 'Sign out',
    description: 'End this session.',
  },
});

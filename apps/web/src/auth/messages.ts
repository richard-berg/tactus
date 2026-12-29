import { defineMessages } from 'react-intl';

export const messages = defineMessages({
  passkeys: {
    id: 'auth.passkeys',
    defaultMessage: 'Passkeys',
    description: 'Account menu link and page heading.',
  },
  usePasskey: {
    id: 'auth.use-passkey',
    defaultMessage: 'Sign in with a passkey',
    description: 'Start sign-in without entering an email address.',
  },
  passkeyHint: {
    id: 'auth.passkey-hint',
    defaultMessage:
      'Use your device’s screen lock or a security key to sign in without an email code.',
    description: 'Passkey explanation.',
  },
  empty: {
    id: 'auth.empty',
    defaultMessage: 'You haven’t added any passkeys yet.',
    description: 'Empty passkey list.',
  },
  unnamed: {
    id: 'auth.unnamed',
    defaultMessage: 'Unnamed passkey',
    description: 'Fallback name for a passkey.',
  },
  label: {
    id: 'auth.label',
    defaultMessage: 'Passkey name (optional)',
    description: 'Label for an optional passkey name.',
  },
  add: {
    id: 'auth.add',
    defaultMessage: 'Add a passkey',
    description: 'Register a new passkey.',
  },
  remove: {
    id: 'auth.remove',
    defaultMessage: 'Remove',
    description: 'Remove a passkey.',
  },
  cancel: {
    id: 'auth.cancel',
    defaultMessage: 'Cancel',
    description: 'Keep this passkey.',
  },
  confirm: {
    id: 'auth.confirm',
    defaultMessage: 'Remove this passkey?',
    description: 'Passkey removal dialog heading.',
  },
  confirmHint: {
    id: 'auth.confirm-hint',
    defaultMessage:
      'You won’t be able to sign in with this passkey. You can still use an email code.',
    description: 'Effect of passkey removal.',
  },
  unavailable: {
    id: 'auth.unavailable',
    defaultMessage:
      'This browser can’t add passkeys. Try another browser or device.',
    description: 'Passkeys are unsupported.',
  },
  failed: {
    id: 'auth.failed',
    defaultMessage: 'Your device couldn’t use this passkey. Please try again.',
    description: 'Browser passkey error.',
  },
  loading: {
    id: 'auth.loading',
    defaultMessage: 'Loading passkeys…',
    description: 'Loading state.',
  },
  home: {
    id: 'auth.home',
    defaultMessage: 'Back to Tactus',
    description: 'Return to the home screen.',
  },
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

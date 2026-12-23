// Replaces the router's own error screen, whose English text is outside the catalog.
import { defineMessages, FormattedMessage } from 'react-intl';

const messages = defineMessages({
  title: {
    id: 'errorpage.failed',
    defaultMessage: 'Something went wrong. Reload the page to try again.',
    description: 'A page failed to render.',
  },
});

export function ErrorPage() {
  return (
    <p role="alert">
      <FormattedMessage {...messages.title} />
    </p>
  );
}

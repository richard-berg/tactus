import { Link } from '@tanstack/react-router';
import { defineMessages, FormattedMessage } from 'react-intl';
import { Button } from '../components/ui/button.tsx';

const messages = defineMessages({
  title: {
    id: 'notfound.title',
    defaultMessage: 'Page not found',
    description: 'Heading for an address that matches no page.',
  },
  home: {
    id: 'notfound.home',
    defaultMessage: 'Go to the home page',
    description: 'Link from the not-found page.',
  },
});

export function NotFoundPage() {
  return (
    <>
      <h1 className="mb-4 text-2xl font-bold">
        <FormattedMessage {...messages.title} />
      </h1>
      <Button asChild variant="link">
        <Link to="/">
          <FormattedMessage {...messages.home} />
        </Link>
      </Button>
    </>
  );
}

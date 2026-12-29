import { useId, type ComponentProps } from 'react';
import { FormattedMessage } from 'react-intl';
import { Button } from '../components/ui/button.tsx';
import { useReadOnly } from './hooks.ts';
import { messages } from './messages.ts';

// Commands must be real buttons: disabled does not stop links.
type ButtonProps = Omit<ComponentProps<typeof Button>, 'asChild'>;
export function CommandButton(props: ButtonProps) {
  const id = useId();
  const locked = useReadOnly();
  if (!locked) return <Button {...props} />;
  return (
    <>
      <Button
        {...props}
        disabled
        aria-describedby={[props['aria-describedby'], id]
          .filter(Boolean)
          .join(' ')}
      />
      <span id={id} className="block text-sm text-muted">
        <FormattedMessage {...messages.locked} />
      </span>
    </>
  );
}

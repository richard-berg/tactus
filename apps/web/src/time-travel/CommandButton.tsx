import {
  createContext,
  useContext,
  useId,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { FormattedMessage } from 'react-intl';
import { Button } from '../components/ui/button.tsx';
import { useReadOnly } from './hooks.ts';
import { messages } from './messages.ts';

const SharedDescription = createContext<string | null>(null);

// Related commands can share a warning as well as the read-only explanation.
export function CommandGroup({
  children,
  descriptionId,
}: {
  children: ReactNode;
  descriptionId?: string | undefined;
}) {
  const id = useId();
  const locked = useReadOnly();
  const description = locked
    ? [descriptionId, id].filter(Boolean).join(' ')
    : (descriptionId ?? null);
  return (
    <SharedDescription value={description}>
      {locked && (
        <p id={id} className="text-sm text-muted">
          <FormattedMessage {...messages.locked} />
        </p>
      )}
      {children}
    </SharedDescription>
  );
}

// Commands must be real buttons: disabled does not stop links.
type ButtonProps = Omit<ComponentProps<typeof Button>, 'asChild'>;
export function CommandButton(props: ButtonProps) {
  const id = useId();
  const locked = useReadOnly();
  const shared = useContext(SharedDescription);
  if (!locked && !shared) return <Button {...props} />;
  return (
    <>
      <Button
        {...props}
        disabled={locked || props.disabled}
        aria-describedby={[props['aria-describedby'], shared ?? id]
          .filter(Boolean)
          .join(' ')}
      />
      {!shared && (
        <span id={id} className="block text-sm text-muted">
          <FormattedMessage {...messages.locked} />
        </span>
      )}
    </>
  );
}

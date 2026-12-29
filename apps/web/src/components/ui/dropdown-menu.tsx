// shadcn DropdownMenu, reduced to the primitives we use and styled with Tactus tokens.
import * as Menu from '@radix-ui/react-dropdown-menu';
import type { ComponentProps } from 'react';
import { cn } from '../../lib/utils.ts';

// Non-modal menus keep Radix from installing a scroll-lock style tag under our CSP.
export function DropdownMenu(props: ComponentProps<typeof Menu.Root>) {
  return <Menu.Root {...props} modal={false} />;
}
export const DropdownMenuTrigger = Menu.Trigger;
export const DropdownMenuLabel = Menu.Label;
export function DropdownMenuContent({
  className,
  ...props
}: ComponentProps<typeof Menu.Content>) {
  return (
    <Menu.Portal>
      <Menu.Content
        sideOffset={6}
        collisionPadding={10}
        className={cn(
          'z-50 max-h-(--radix-dropdown-menu-content-available-height) max-w-(--radix-dropdown-menu-content-available-width) overflow-auto rounded-lg border border-line/40 bg-bg p-2 text-sm wrap-anywhere shadow-lg',
          className,
        )}
        {...props}
      />
    </Menu.Portal>
  );
}
export function DropdownMenuItem({
  className,
  ...props
}: ComponentProps<typeof Menu.Item>) {
  return (
    <Menu.Item
      className={cn(
        'flex min-h-(--tactus-min-target) cursor-pointer items-center gap-3 rounded-md px-3 py-2 outline-none data-highlighted:bg-accent data-highlighted:text-on-accent data-disabled:opacity-50',
        className,
      )}
      {...props}
    />
  );
}

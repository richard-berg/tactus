// From `shadcn add button`, cut to what's used, on our tokens and logical utilities.
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';
import { cn } from '../../lib/utils.ts';

const buttonVariants = cva(
  // Every size is at least a 44px target (ADR-032).
  'inline-flex min-h-(--tactus-min-target) min-w-(--tactus-min-target) cursor-pointer items-center justify-center gap-2 rounded-md font-medium disabled:pointer-events-none disabled:opacity-50',
  {
    variants: {
      variant: {
        default: 'bg-accent text-on-accent hover:underline',
        outline: 'border border-line bg-bg text-fg hover:bg-surface',
        link: 'text-accent underline underline-offset-4',
      },
      size: {
        default: 'px-4 py-2',
        sm: 'px-3 py-1 text-sm',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
);

export function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot : 'button';
  return (
    <Comp
      className={cn(buttonVariants({ variant, size }), className)}
      {...(asChild ? {} : { type: 'button' as const })}
      {...props}
    />
  );
}

import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '@/lib/utils';

/**
 * shadcn/ui Button, restyled onto the app's design tokens: rounded-control,
 * 13px text and an opacity-based hover, so every button in the app matches
 * whether or not it goes through this component.
 */
const buttonVariants = cva(
  'inline-flex cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap font-medium transition-opacity outline-none focus-visible:ring-2 focus-visible:ring-ring/40 enabled:hover:opacity-85 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-40 aria-disabled:pointer-events-none aria-disabled:opacity-40 [&_svg]:pointer-events-none [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default:
          'border border-transparent bg-primary-soft text-primary-foreground',
        secondary: 'border border-edge/60 bg-raised text-soft',
        outline: 'border border-edge bg-transparent text-soft',
        destructive:
          'border border-transparent bg-danger text-destructive-foreground',
        'destructive-outline':
          'border border-danger/60 bg-transparent text-danger',
        ghost:
          'border border-transparent bg-transparent text-muted transition-colors hover:bg-raised hover:text-heading hover:opacity-100',
        // Small controls of the shell: language, theme, sign out.
        bar: 'border border-border bg-transparent font-normal transition-colors enabled:hover:bg-raised enabled:hover:opacity-100',
        // A word in a line of text.
        link: 'bg-transparent font-normal text-muted enabled:hover:text-body enabled:hover:opacity-100',
        // Draws itself (a tab, an avatar): only the behaviour of a button.
        plain:
          'bg-transparent font-normal transition-colors enabled:hover:opacity-100',
      },
      size: {
        default: 'rounded-control px-4 py-1.75 text-ui',
        sm: 'rounded-chip px-2.5 py-1 text-xs',
        icon: 'size-8 rounded-md text-base',
        bar: 'h-8 rounded-md px-2.5 text-ui leading-none',
        none: '',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

export interface ButtonProps
  extends React.ComponentProps<'button'>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  /**
   * What it does is running: pressing it does nothing, and it keeps the focus,
   * which a disabled button loses to the top of the page.
   */
  busy?: boolean;
}

const Button = ({
  className,
  variant,
  size,
  asChild = false,
  busy = false,
  onClick,
  ...props
}: ButtonProps) => {
  const Comp = asChild ? Slot : 'button';
  return (
    <Comp
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
      {...(busy && { 'aria-busy': true, 'aria-disabled': true })}
      // Enter in a form's field comes here as well.
      onClick={busy ? (e) => e.preventDefault() : onClick}
    />
  );
};

// eslint-disable-next-line react-refresh/only-export-components
export { Button, buttonVariants };

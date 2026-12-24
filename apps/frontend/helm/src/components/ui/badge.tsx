import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '@/lib/utils';

/** shadcn/ui Badge, restyled onto the app's design tokens as a status pill. */
const badgeVariants = cva(
  'inline-flex items-center gap-1.25 rounded-full border whitespace-nowrap px-2.25 py-0.5 text-micro font-semibold tracking-caps',
  {
    variants: {
      variant: {
        default: 'border-primary/25 bg-primary/10 text-primary-soft',
        success: 'border-success/25 bg-success/10 text-success',
        warning: 'border-warning/25 bg-warning/10 text-warning',
        destructive: 'border-danger/25 bg-danger/10 text-danger',
        muted: 'border-border bg-surface text-muted',
        outline: 'border-border bg-card text-muted',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
);

export interface BadgeProps
  extends
    React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <span className={cn(badgeVariants({ variant }), className)} {...props} />
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export { Badge, badgeVariants };

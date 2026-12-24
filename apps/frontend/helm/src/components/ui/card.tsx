import * as React from 'react';

import { cn } from '@/lib/utils';

/** shadcn/ui Card on app tokens — the app's standard panel surface. */
const Card = ({ className, ...props }: React.ComponentProps<'div'>) => (
  <div
    className={cn(
      'rounded-[14px] border border-border bg-card text-card-foreground',
      className,
    )}
    {...props}
  />
);

const CardHeader = ({ className, ...props }: React.ComponentProps<'div'>) => (
  <div className={cn('flex flex-col gap-1 p-5', className)} {...props} />
);

const CardTitle = ({ className, ...props }: React.ComponentProps<'h3'>) => (
  // Children arrive via the props spread — the rule can't see them.
  // eslint-disable-next-line jsx-a11y/heading-has-content
  <h3
    className={cn('text-base font-semibold text-heading', className)}
    {...props}
  />
);

const CardDescription = ({
  className,
  ...props
}: React.ComponentProps<'p'>) => (
  <p className={cn('text-xs text-muted', className)} {...props} />
);

const CardContent = ({ className, ...props }: React.ComponentProps<'div'>) => (
  <div className={cn('p-5 pt-0', className)} {...props} />
);

const CardFooter = ({ className, ...props }: React.ComponentProps<'div'>) => (
  <div className={cn('flex items-center p-5 pt-0', className)} {...props} />
);

export {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
};

import * as React from 'react';

import { cn } from '@/lib/utils';

/** shadcn/ui Table, restyled onto the app's design tokens. */
const Table = ({ className, ...props }: React.ComponentProps<'table'>) => (
  <div className="overflow-x-auto rounded-xl border border-border max-md:max-w-full">
    <table
      className={cn('w-full border-collapse text-[13px]', className)}
      {...props}
    />
  </div>
);

const TableHeader = ({
  className,
  ...props
}: React.ComponentProps<'thead'>) => (
  <thead className={cn('bg-surface', className)} {...props} />
);

const TableBody = ({ className, ...props }: React.ComponentProps<'tbody'>) => (
  <tbody className={className} {...props} />
);

const TableRow = ({ className, ...props }: React.ComponentProps<'tr'>) => (
  <tr
    className={cn(
      'border-b border-border-soft transition-colors last:border-b-0 hover:bg-surface',
      className,
    )}
    {...props}
  />
);

const TableHead = ({ className, ...props }: React.ComponentProps<'th'>) => (
  <th
    className={cn(
      'border-b border-border px-4 py-[11px] text-left text-[11px] font-semibold tracking-[0.5px] text-muted uppercase',
      className,
    )}
    {...props}
  />
);

const TableCell = ({ className, ...props }: React.ComponentProps<'td'>) => (
  <td
    className={cn('px-4 py-[11px] align-middle text-body', className)}
    {...props}
  />
);

export { Table, TableHeader, TableBody, TableRow, TableHead, TableCell };

import * as React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/utils';

/** shadcn/ui Dialog, restyled onto the app's design tokens. */
const Dialog = DialogPrimitive.Root;
const DialogTrigger = DialogPrimitive.Trigger;
const DialogPortal = DialogPrimitive.Portal;
const DialogClose = DialogPrimitive.Close;

const DialogOverlay = ({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) => (
  <DialogPrimitive.Overlay
    className={cn('fixed inset-0 z-dialog bg-black/65', className)}
    {...props}
  />
);

const stay = (e: Event) => e.preventDefault();

const DialogContent = ({
  className,
  children,
  busy = false,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  /** Something is being saved: it cannot be closed until that has an answer. */
  busy?: boolean;
}) => {
  const { t } = useTranslation();
  // Radix gives the focus back to its own trigger only, and these dialogs are
  // opened by state: it would land at the top of the page.
  const opener = React.useRef<Element | null>(null);
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        className={cn(
          'fixed top-1/2 left-1/2 z-dialog flex max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-130 -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-panel border border-border bg-card',
          className,
        )}
        onOpenAutoFocus={() => {
          opener.current = document.activeElement;
        }}
        onCloseAutoFocus={() => {
          if (opener.current instanceof HTMLElement) opener.current.focus();
        }}
        {...props}
        {...(busy && { onEscapeKeyDown: stay, onInteractOutside: stay })}
      >
        {children}
        <DialogPrimitive.Close
          disabled={busy}
          className="absolute top-3 right-3.5 inline-flex size-8 cursor-pointer items-center justify-center rounded-md border-none bg-transparent text-muted outline-none hover:bg-border hover:text-heading focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
        >
          <X className="size-4" aria-hidden="true" />
          <span className="sr-only">{t('common.close')}</span>
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPortal>
  );
};

function DialogHeader({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        'flex shrink-0 items-center justify-between border-b border-border py-4 pr-14 pl-5',
        className,
      )}
      {...props}
    />
  );
}

const DialogTitle = ({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) => (
  <DialogPrimitive.Title
    className={cn(
      'min-w-0 text-base font-semibold wrap-anywhere text-heading',
      className,
    )}
    {...props}
  />
);

const DialogDescription = ({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) => (
  <DialogPrimitive.Description
    className={cn('text-xs text-muted', className)}
    {...props}
  />
);

/** The form of a dialog: it scrolls where the screen is lower than the form. */
function DialogForm({ className, ...props }: React.ComponentProps<'form'>) {
  return (
    <form
      noValidate
      className={cn(
        'flex min-h-0 flex-col gap-4 overflow-y-auto p-5',
        className,
      )}
      {...props}
    />
  );
}

function DialogFooter({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn('flex justify-end gap-2 pt-1', className)} {...props} />
  );
}

export {
  Dialog,
  DialogTrigger,
  DialogPortal,
  DialogClose,
  DialogOverlay,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogForm,
  DialogFooter,
};

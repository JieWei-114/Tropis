import type { ReactNode } from 'react';

interface PageProps {
  title: string;
  /** One sentence for someone who sees it for the first time. */
  intro: string;
  /** What can be done with the page as a whole. */
  actions?: ReactNode;
  children: ReactNode;
}

/** The frame of every page: centred, and what it is for is said first. */
export function Page({ title, intro, actions, children }: PageProps) {
  return (
    <div className="mx-auto flex w-full max-w-300 flex-col gap-10 px-8 pt-9 pb-12 max-md:gap-8 max-md:px-4 max-md:pt-6">
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div className="max-w-150">
          <h1 className="text-2xl font-bold tracking-title text-heading">
            {title}
          </h1>
          <p className="mt-1.5 text-sm text-pretty text-muted">{intro}</p>
        </div>
        {actions && (
          <div className="flex flex-wrap items-center gap-3">{actions}</div>
        )}
      </header>
      {children}
    </div>
  );
}

interface SectionProps {
  title: string;
  intro?: ReactNode;
  /** `side`: the heading in a column of its own, for lists that need no width. */
  layout?: 'stacked' | 'side';
  children: ReactNode;
}

/** One thing a page is for: the question it answers, then the answer. */
export function Section({
  title,
  intro,
  layout = 'stacked',
  children,
}: SectionProps) {
  return (
    <section
      className={
        layout === 'side'
          ? 'grid grid-cols-[15rem_minmax(0,1fr)] gap-x-10 gap-y-3 max-rail:grid-cols-1'
          : 'flex flex-col gap-4'
      }
    >
      <div>
        <h2 className="text-base font-semibold text-heading">{title}</h2>
        {intro && (
          <p className="mt-0.5 text-ui text-pretty text-muted">{intro}</p>
        )}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

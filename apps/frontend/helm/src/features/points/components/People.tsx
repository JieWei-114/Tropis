import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { User } from '../../../lib/api';
import { typing } from '../../../lib/useDraft';
import { cn } from '../../../lib/utils';

const SEARCH_DELAY_MS = 300;

/** The search box; `onSearch` hears it once the typing pauses. */
export function PeopleSearch({
  onSearch,
}: {
  onSearch: (text: string) => void;
}) {
  const { t } = useTranslation();
  const [{ text, composing }, setTyped] = useState({
    text: '',
    composing: false,
  });
  useEffect(() => {
    if (composing) return;
    const timer = setTimeout(() => onSearch(text.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text, composing, onSearch]);

  return (
    <Input
      type="search"
      aria-label={t('points.people.search')}
      placeholder={t('points.people.search')}
      value={text}
      maxLength={200}
      {...typing((text, composing) => setTyped({ text, composing }))}
    />
  );
}

/** Whose ledger to look at. */
export function PeopleList({
  users,
  chosen,
  onChoose,
}: {
  users: User[];
  chosen: string;
  onChoose: (userId: string) => void;
}) {
  return (
    <ul className="flex flex-col gap-0.5 rounded-xl border border-border bg-card p-1.5">
      {users.map((user) => (
        <li key={user.id}>
          <Button
            variant="plain"
            size="none"
            aria-current={user.id === chosen || undefined}
            className={cn(
              'w-full flex-col items-start gap-0 rounded-lg px-3 py-2 text-left',
              user.id === chosen
                ? 'bg-primary/10 text-heading'
                : 'text-body hover:bg-raised',
            )}
            onClick={() => onChoose(user.id)}
          >
            <span
              className="w-full truncate text-ui font-medium"
              title={user.name}
            >
              {user.name}
            </span>
            <span
              className="w-full truncate text-xs text-muted"
              title={user.email}
            >
              {user.email}
            </span>
          </Button>
        </li>
      ))}
    </ul>
  );
}

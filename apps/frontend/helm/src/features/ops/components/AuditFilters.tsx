import { useEffect, useId, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { typing } from '../../../lib/useDraft';
import { actionLabel } from '../actionLabel';
import { useNameOf, usePeopleNamed } from '../api/audit';
import { dayOf, type AuditView } from '../useAuditView';

/** Radix keeps '' for "nothing chosen", so "all of them" has a value. */
const ANY = 'any';
const SEARCH_DELAY_MS = 300;

function Field({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
    </div>
  );
}

/** Finds somebody by name or email; an ID still finds one who is gone. */
function PersonFilter({
  id,
  who,
  onWho,
}: {
  id: string;
  who: string;
  onWho: (userId: string) => void;
}) {
  const { t } = useTranslation();
  const [{ text, composing }, setTyped] = useState({
    text: '',
    composing: false,
  });
  const [search, setSearch] = useState('');
  const people = usePeopleNamed(search);
  const name = useNameOf(who);
  useEffect(() => {
    if (composing) return;
    const timer = setTimeout(() => setSearch(text.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text, composing]);

  const choose = (userId: string) => {
    setTyped({ text: '', composing: false });
    setSearch('');
    onWho(userId);
  };

  if (who) {
    return (
      <Button
        id={id}
        variant="outline"
        className="w-full justify-between font-normal"
        aria-label={t('ops.audit.whoClear', { name: name ?? who })}
        onClick={() => onWho('')}
      >
        <span className="truncate">{name ?? who}</span>
        <X className="size-3.5" aria-hidden="true" />
      </Button>
    );
  }
  const option =
    'w-full flex-col items-start gap-0 rounded-md px-2.5 py-1.5 text-left hover:bg-raised';
  return (
    <div className="relative">
      <Input
        id={id}
        type="search"
        autoComplete="off"
        maxLength={128}
        placeholder={t('ops.audit.whoPlaceholder')}
        value={text}
        onKeyDown={(e) => {
          if (e.key === 'Escape') choose('');
        }}
        {...typing((text, composing) => setTyped({ text, composing }))}
      />
      {search && text && people.data && (
        <ul
          aria-label={t('ops.audit.matches')}
          className="absolute top-full right-0 left-0 z-20 mt-1 flex flex-col rounded-lg border border-border bg-card p-1 shadow-lg"
        >
          {people.data.map((user) => (
            <li key={user.id}>
              <Button
                variant="plain"
                size="none"
                className={option}
                onClick={() => choose(user.id)}
              >
                <span className="w-full truncate text-ui font-medium text-body">
                  {user.name}
                </span>
                <span className="w-full truncate text-xs text-muted">
                  {user.email}
                </span>
              </Button>
            </li>
          ))}
          {people.data.length === 0 && (
            <li>
              <Button
                variant="plain"
                size="none"
                className={option}
                onClick={() => choose(search)}
              >
                <span className="text-ui text-pretty whitespace-normal text-body">
                  {t('ops.audit.noMatch')}
                </span>
                <span className="w-full truncate text-xs text-muted">
                  {t('ops.audit.useId', { id: search })}
                </span>
              </Button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

/** Who, what, how it went, and when. */
export function AuditFilters({
  view,
  actions,
  onChange,
}: {
  view: AuditView;
  /** What was done in the period. */
  actions: string[];
  onChange: (patch: Partial<AuditView>) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  // A link can name one that nobody took in this period.
  const offered = [...new Set([...actions, view.action])]
    .filter(Boolean)
    .map((action) => ({ action, label: actionLabel(t, action) }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const day = (which: 'from' | 'to') => (
    <Field label={t(`ops.audit.${which}`)} htmlFor={`${id}-${which}`}>
      <Input
        id={`${id}-${which}`}
        type="date"
        max={dayOf(new Date())}
        value={view[which]}
        onChange={(e) => onChange({ [which]: e.target.value })}
      />
    </Field>
  );
  return (
    <div className="mb-4 grid grid-cols-[minmax(0,1.4fr)_minmax(0,1.4fr)_repeat(3,minmax(0,1fr))] gap-3 max-rail:grid-cols-6 max-md:grid-cols-2 max-rail:[&>*]:col-span-2 max-md:[&>*]:col-span-1 max-rail:[&>*:nth-child(-n+2)]:col-span-3 max-md:[&>*:nth-child(-n+3)]:col-span-2">
      <Field label={t('ops.audit.who')} htmlFor={`${id}-who`}>
        <PersonFilter
          id={`${id}-who`}
          who={view.who}
          onWho={(who) => onChange({ who })}
        />
      </Field>
      <Field label={t('ops.audit.action')} htmlFor={`${id}-action`}>
        <Select
          value={view.action || ANY}
          onValueChange={(v) => onChange({ action: v === ANY ? '' : v })}
        >
          <SelectTrigger id={`${id}-action`} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>{t('ops.audit.anyAction')}</SelectItem>
            {offered.map(({ action, label }) => (
              <SelectItem key={action} value={action}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Field label={t('ops.audit.result')} htmlFor={`${id}-result`}>
        <Select
          value={view.result || ANY}
          onValueChange={(v) =>
            onChange({ result: v === ANY ? '' : (v as AuditView['result']) })
          }
        >
          <SelectTrigger id={`${id}-result`} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>{t('ops.audit.anyResult')}</SelectItem>
            <SelectItem value="success">{t('ops.audit.success')}</SelectItem>
            <SelectItem value="error">{t('ops.audit.error')}</SelectItem>
          </SelectContent>
        </Select>
      </Field>
      {day('from')}
      {day('to')}
    </div>
  );
}

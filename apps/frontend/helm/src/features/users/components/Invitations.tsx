import { useEffect, useRef, type ReactNode, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { InvitationChain, Member } from '../../../lib/api';
import { cn } from '../../../lib/utils';
import { useAuthStore } from '../../../state/zustand/authStore';

type Choose = (userId: string) => void;

/**
 * Who invited one person, back to whoever came first, and whom that person
 * invited. A list read from the top, not a drawing of the whole network: the
 * question is always about somebody, and every name leads on to the next.
 */
export default function Invitations({
  chain: { available, member, inviters, more },
  invited,
  onChoose,
}: {
  chain: InvitationChain;
  /** Their InvitedList, or why it is not there yet. */
  invited: ReactNode;
  onChoose: Choose;
}) {
  const { t } = useTranslation();
  const chosen = member?.userId;

  // The name that was pressed is drawn anew as the chosen one, or is gone, and
  // the focus with it.
  const current = useRef<HTMLLIElement>(null);
  const last = useRef(chosen);
  useEffect(() => {
    if (last.current === chosen) return;
    last.current = chosen;
    if (document.activeElement !== document.body) return;
    current.current?.focus({ preventScroll: true });
  }, [chosen]);

  if (!available || !member) {
    return (
      <div role="status" className="max-w-160 text-ui">
        <p className="font-medium text-heading">
          {t('users.invitations.offTitle')}
        </p>
        <p className="mt-1 text-pretty text-muted">
          {t('users.invitations.offBody')}
        </p>
      </div>
    );
  }

  const first = inviters.at(-1);
  const noInvitation = t('users.invitations.first');
  return (
    <>
      <p className="mb-5 max-w-160 text-xs text-pretty text-muted">
        {t('users.invitations.help')}
      </p>
      <div className="grid gap-x-10 gap-y-6 md:grid-cols-2">
        <div className="min-w-0">
          <Heading>
            {t('users.invitations.chain', { name: member.name })}
          </Heading>
          {more && first && (
            <Button
              variant="outline"
              size="sm"
              className="mb-3"
              onClick={() => onChoose(first.userId)}
            >
              {t('users.invitations.earlier')}
            </Button>
          )}
          <ol>
            {[...inviters].reverse().map((person) => (
              <Person
                key={person.userId}
                person={person}
                onChoose={onChoose}
                note={person === first && !more ? noInvitation : undefined}
                line
              />
            ))}
            <Person
              key={`chosen ${member.userId}`}
              ref={current}
              person={member}
              note={first ? undefined : noInvitation}
              chosen
            />
          </ol>
        </div>
        <div className="min-w-0">
          <Heading>
            {t('users.invitations.invited', { name: member.name })}
          </Heading>
          {invited}
        </div>
      </div>
    </>
  );
}

/** Whom somebody invited. */
export function InvitedList({
  people,
  onChoose,
}: {
  people: Member[];
  onChoose: Choose;
}) {
  return (
    <ul>
      {people.map((person) => (
        <Person key={person.userId} person={person} onChoose={onChoose} />
      ))}
    </ul>
  );
}

const Heading = ({ children }: { children: ReactNode }) => (
  <h3 className="mb-3 text-ui font-semibold wrap-anywhere text-heading">
    {children}
  </h3>
);

/** One name. Whoever deleted their account has none, and leads nowhere. */
function Person({
  ref,
  person,
  note,
  chosen = false,
  line = false,
  onChoose,
}: {
  ref?: Ref<HTMLLIElement>;
  person: Member;
  note?: ReactNode;
  chosen?: boolean;
  /** Down to the next one, whom this one invited. */
  line?: boolean;
  onChoose?: Choose;
}) {
  const { t } = useTranslation();
  const me = useAuthStore((s) => s.userId);
  const name = person.removed ? t('users.invitations.removed') : person.name;
  return (
    <li
      ref={ref}
      tabIndex={chosen ? -1 : undefined}
      aria-current={chosen || undefined}
      className="relative flex min-h-12 items-start gap-3 rounded-md outline-none last:min-h-8 focus-visible:ring-2 focus-visible:ring-ring/40"
    >
      {line && (
        <span
          aria-hidden="true"
          className="absolute top-8 bottom-0 left-4 w-px bg-edge"
        />
      )}
      <span
        aria-hidden="true"
        className={cn(
          'flex size-8 shrink-0 items-center justify-center rounded-full text-ui font-semibold',
          chosen
            ? 'bg-primary-soft text-primary-foreground'
            : 'bg-raised text-muted',
        )}
      >
        {person.removed ? '–' : name.charAt(0).toUpperCase()}
      </span>
      <div className="min-w-0 pt-1">
        <div className="flex min-h-6 flex-wrap items-center gap-x-2">
          {chosen || person.removed ? (
            <span
              className={cn(
                'text-ui wrap-anywhere',
                chosen ? 'font-semibold text-heading' : 'text-muted italic',
              )}
            >
              {name}
            </span>
          ) : (
            <Button
              variant="link"
              size="none"
              className="min-w-0 text-left whitespace-normal"
              onClick={() => onChoose?.(person.userId)}
            >
              <span className="text-ui wrap-anywhere text-body underline underline-offset-3">
                {name}
              </span>
            </Button>
          )}
          {person.userId === me && (
            <Badge variant="muted">{t('users.invitations.you')}</Badge>
          )}
        </div>
        {note && <p className="pb-2 text-xs text-muted">{note}</p>}
      </div>
    </li>
  );
}

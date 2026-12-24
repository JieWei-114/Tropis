import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import type { User } from '../../../lib/api';
import { useAvatar } from '../api/queries';

/** Their picture, or their initial without one; pressed, it takes a new one. */
export function Avatar({
  user,
  pending,
  onUpload,
}: {
  user: User;
  /** Not created yet: nobody to ask about. */
  pending: boolean;
  onUpload?: (user: User) => void;
}) {
  const { t } = useTranslation();
  const { data: url } = useAvatar(user.id, !pending);
  const [broken, setBroken] = useState<string>();
  const picture = url && url !== broken ? url : null;
  const label = t(
    picture ? 'users.table.changeAvatarTitle' : 'users.table.uploadAvatarTitle',
  );
  return (
    <Button
      type="button"
      variant="plain"
      size="none"
      className="size-9 shrink-0 rounded-full bg-raised text-ui font-semibold text-muted hover:text-primary-soft"
      disabled={pending}
      onClick={() => onUpload?.(user)}
      title={label}
      aria-label={label}
    >
      {picture ? (
        // Image convention: lazy + explicit dimensions + alt
        <img
          src={picture}
          alt={t('users.table.avatarAlt', { name: user.name })}
          loading="lazy"
          width={36}
          height={36}
          className="size-9 rounded-full object-cover"
          onError={() => setBroken(picture)}
        />
      ) : (
        user.name.charAt(0).toUpperCase()
      )}
    </Button>
  );
}

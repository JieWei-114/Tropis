import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { z } from 'zod';
import type {
  User,
  CreateUserPayload,
  ReplaceUserPayload,
} from '../../../lib/api';
import { errorMessage } from '../../../lib/error';
import { useAuthStore } from '../../../state/zustand/authStore';
import { useZodForm, optionalAgeString } from '../../../lib/forms';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogForm,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

interface Props {
  user: User | null; // null = create mode, User = edit mode
  onClose: () => void;
  onSave: (
    data: CreateUserPayload | ReplaceUserPayload,
    method: 'POST' | 'PUT',
  ) => Promise<void>;
}

/**
 * Create requires a password; edit accepts blank = "keep current". Editing
 * your own account (`ownEmail` set) and changing the email or the password
 * also needs the current password: the server asks for it so a stolen session
 * cannot take the account over, and counts a wrong one as a failed login.
 * Asking here, before the request, keeps a forgotten field from costing a
 * login attempt.
 */
function makeSchema(isEdit: boolean, ownEmail: string | null, t: TFunction) {
  const base = z.object({
    name: z.string().min(1, t('users.validation.nameRequired')),
    email: z.string().email(t('users.validation.emailInvalid')),
    password: isEdit
      ? z
          .string()
          .refine(
            (v) => v === '' || v.length >= 8,
            t('users.validation.passwordMin8'),
          )
      : z.string().min(8, t('users.validation.passwordMin8')),
    age: optionalAgeString(t('users.validation.ageRange')),
    status: z.enum(['active', 'inactive']),
    currentPassword: z.string(),
  });
  if (ownEmail === null) return base;
  return base.refine(
    (v) =>
      v.currentPassword !== '' ||
      (v.password === '' && v.email.toLowerCase() === ownEmail.toLowerCase()),
    {
      message: t('users.validation.currentPasswordRequired'),
      path: ['currentPassword'],
    },
  );
}

type FormValues = z.infer<ReturnType<typeof makeSchema>>;

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="text-xs text-danger">
      {message}
    </p>
  );
}

export function UserModal({ user, onClose, onSave }: Props) {
  const { t } = useTranslation();
  const isEdit = user !== null;
  const me = useAuthStore((s) => s.userId);
  const isSelf = isEdit && user.id === me;
  const ownEmail = isSelf ? user.email : null;
  const [error, setError] = useState('');

  const schema = useMemo(
    () => makeSchema(isEdit, ownEmail, t),
    [isEdit, ownEmail, t],
  );
  const {
    register,
    handleSubmit,
    setValue,
    watch,
    formState: { errors, isSubmitting },
  } = useZodForm(schema, {
    defaultValues: {
      name: user?.name ?? '',
      email: user?.email ?? '',
      password: '',
      // The server answers 0 for an age nobody gave.
      age: user?.age ? String(user.age) : '',
      status: user?.status ?? 'active',
      currentPassword: '',
    },
  });
  const status = watch('status');

  const onSubmit = async ({
    name,
    email,
    password,
    age,
    status,
    currentPassword,
  }: FormValues) => {
    setError('');
    try {
      if (isEdit) {
        // PUT — send all required fields
        const body: ReplaceUserPayload = {
          name,
          email,
          status,
          ...(age ? { age: Number(age) } : {}),
          ...(password ? { password } : {}),
          ...(isSelf && currentPassword ? { currentPassword } : {}),
        };
        await onSave(body, 'PUT');
      } else {
        // POST — password required
        const body: CreateUserPayload = {
          name,
          email,
          password,
          ...(age ? { age: Number(age) } : {}),
        };
        await onSave(body, 'POST');
      }
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !isSubmitting && onClose()}>
      {/* `.modal` class hook kept for the e2e suite */}
      <DialogContent
        className="modal"
        aria-describedby={undefined}
        busy={isSubmitting}
      >
        <DialogHeader>
          <DialogTitle>
            {isEdit ? t('users.modal.editTitle') : t('users.modal.newTitle')}
          </DialogTitle>
        </DialogHeader>

        <DialogForm
          onSubmit={(e) => {
            void handleSubmit(onSubmit)(e);
          }}
        >
          {error && (
            <p
              role="alert"
              className="rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger"
            >
              {error}
            </p>
          )}

          <div className="flex gap-3.5 max-md:flex-col max-md:gap-4">
            <div className="flex flex-1 flex-col gap-1.25">
              <Label htmlFor="user-name">{t('users.modal.name')}</Label>
              <Input
                id="user-name"
                data-testid="user-name"
                aria-invalid={errors.name ? true : undefined}
                aria-describedby={errors.name ? 'user-name-error' : undefined}
                {...register('name')}
              />
              <FieldError id="user-name-error" message={errors.name?.message} />
            </div>
            <div className="flex flex-1 flex-col gap-1.25">
              <Label htmlFor="user-email">{t('users.modal.email')}</Label>
              <Input
                id="user-email"
                data-testid="user-email"
                type="email"
                autoComplete="off"
                aria-invalid={errors.email ? true : undefined}
                aria-describedby={errors.email ? 'user-email-error' : undefined}
                {...register('email')}
              />
              <FieldError
                id="user-email-error"
                message={errors.email?.message}
              />
            </div>
          </div>

          <div className="flex gap-3.5 max-md:flex-col max-md:gap-4">
            <div className="flex flex-1 flex-col gap-1.25">
              <Label htmlFor="user-password">
                {isEdit
                  ? t('users.modal.passwordKeep')
                  : t('users.modal.password')}
              </Label>
              <Input
                id="user-password"
                data-testid="user-password"
                type="password"
                // Someone else's: not the one the browser keeps for the reader.
                autoComplete="new-password"
                aria-invalid={errors.password ? true : undefined}
                aria-describedby={
                  errors.password ? 'user-password-error' : undefined
                }
                {...register('password')}
              />
              <FieldError
                id="user-password-error"
                message={errors.password?.message}
              />
            </div>
            <div className="flex flex-1 flex-col gap-1.25">
              <Label htmlFor="user-age">{t('users.modal.age')}</Label>
              <Input
                id="user-age"
                data-testid="user-age"
                type="number"
                min={0}
                max={120}
                aria-invalid={errors.age ? true : undefined}
                aria-describedby={errors.age ? 'user-age-error' : undefined}
                {...register('age')}
              />
              <FieldError id="user-age-error" message={errors.age?.message} />
            </div>
          </div>

          {isEdit && (
            <div className="flex flex-1 flex-col gap-1.25">
              <Label htmlFor="user-status">{t('users.modal.status')}</Label>
              <Select
                value={status}
                onValueChange={(v) =>
                  setValue('status', v as FormValues['status'])
                }
              >
                <SelectTrigger id="user-status" data-testid="user-status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">
                    {t('users.status.active')}
                  </SelectItem>
                  <SelectItem value="inactive">
                    {t('users.status.inactive')}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}

          {isSelf && (
            <div className="flex flex-1 flex-col gap-1.25">
              <Label htmlFor="user-current-password">
                {t('users.modal.currentPassword')}
              </Label>
              <Input
                id="user-current-password"
                data-testid="user-current-password"
                type="password"
                autoComplete="current-password"
                aria-invalid={errors.currentPassword ? true : undefined}
                aria-describedby={
                  errors.currentPassword
                    ? 'user-current-password-error'
                    : undefined
                }
                {...register('currentPassword')}
              />
              <FieldError
                id="user-current-password-error"
                message={errors.currentPassword?.message}
              />
            </div>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              disabled={isSubmitting}
              onClick={onClose}
            >
              {t('common.cancel')}
            </Button>
            <Button type="submit" busy={isSubmitting}>
              {isSubmitting
                ? t('common.saving')
                : isEdit
                  ? t('users.modal.save')
                  : t('users.modal.create')}
            </Button>
          </DialogFooter>
        </DialogForm>
      </DialogContent>
    </Dialog>
  );
}

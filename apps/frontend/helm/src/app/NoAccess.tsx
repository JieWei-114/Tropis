import { useTranslation } from 'react-i18next';
import { Lock } from 'lucide-react';
import { Card } from '@/components/ui/card';

/** In place of a page someone may not see. */
export function NoAccess() {
  const { t } = useTranslation();
  return (
    <div className="mx-auto w-full max-w-300 px-8 py-9 max-md:px-4 max-md:py-6">
      <Card className="flex min-h-80 flex-col items-center justify-center gap-3 rounded-xl p-8 text-center">
        <Lock className="size-7 text-muted" aria-hidden="true" />
        <h1 className="text-base font-semibold text-heading">
          {t('common.noAccess.title')}
        </h1>
        <p className="max-w-90 text-ui text-pretty text-muted">
          {t('common.noAccess.body')}
        </p>
      </Card>
    </div>
  );
}

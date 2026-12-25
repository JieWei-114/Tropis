import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  createMetricsExport,
  EXPORT_METRICS,
  type ExportMetric,
} from '../../../lib/api';
import { errorMessage, parseApiError } from '../../../lib/error';
import { useFormat } from '../../../lib/format';
import { analyticsKeys } from '../api/keys';
import { useMetricsExport } from '../api/queries';
import { useExportView } from '../useExportView';

const DAY_MS = 24 * 60 * 60_000;
const MAX_DAYS = 366;

/** A day of the figures, which are kept by UTC day. */
const daysAgo = (days: number) =>
  new Date(Date.now() - days * DAY_MS).toISOString().slice(0, 10);

/** What is wrong with the period, as a key of `analytics.export`. */
function problemOf(from: string, to: string) {
  if (!from || !to) return 'missing';
  const days = (Date.parse(to) - Date.parse(from)) / DAY_MS;
  if (days < 0) return 'order';
  return days >= MAX_DAYS ? 'tooLong' : null;
}

/** One metric over a period, made in the background, then a file to download. */
export default function MetricsExport() {
  const { t } = useTranslation();
  const format = useFormat();
  const qc = useQueryClient();
  const ids = useId();
  const [view, setView] = useExportView();
  const [metric, setMetric] = useState<ExportMetric>('daily_active_users');
  // Yesterday is the last day that is complete.
  const [from, setFrom] = useState(() => daysAgo(30));
  const [to, setTo] = useState(() => daysAgo(1));
  const problem = problemOf(from, to);

  // Pressed again after a lost answer, it is the same request and makes no
  // second file; once answered, the next press asks for a new one.
  const key = useRef({ form: '', value: '' });
  const create = useMutation({
    mutationFn: () => {
      const form = [metric, from, to].join();
      if (key.current.form !== form) {
        key.current = { form, value: crypto.randomUUID() };
      }
      return createMetricsExport(
        { metric, firstDay: from, lastDay: to },
        key.current.value,
      );
    },
    onSuccess: (made) => {
      key.current = { form: '', value: '' };
      qc.setQueryData(analyticsKeys.export(made.id), made);
      setView({ export: made.id });
    },
  });
  const { data: made, error } = useMetricsExport(view.export);
  const making = create.isPending || made?.status === 'pending';
  const failure = create.error
    ? errorMessage(create.error)
    : error &&
      (parseApiError(error).code === 'NOT_FOUND'
        ? t('analytics.export.gone')
        : errorMessage(error));
  const period = made && {
    metric: t(`analytics.export.metrics.${made.metric}`),
    from: format.day(made.firstDay),
    to: format.day(made.lastDay),
    until: made.expiresAt && format.dateTime(Date.parse(made.expiresAt)),
  };

  return (
    <Card className="flex flex-col gap-4 rounded-xl p-5 max-md:p-4">
      <form
        className="flex flex-wrap items-end gap-3.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (!problem) create.mutate();
        }}
      >
        <div className="flex min-w-60 flex-1 flex-col gap-1.25 max-md:w-full">
          <Label htmlFor={`${ids}metric`}>{t('analytics.export.metric')}</Label>
          <Select
            value={metric}
            onValueChange={(v) => setMetric(v as ExportMetric)}
          >
            <SelectTrigger id={`${ids}metric`} aria-describedby={`${ids}about`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {EXPORT_METRICS.map((name) => (
                <SelectItem key={name} value={name}>
                  {t(`analytics.export.metrics.${name}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {(
          [
            ['from', from, setFrom],
            ['to', to, setTo],
          ] as const
        ).map(([name, value, set]) => (
          <div key={name} className="flex w-40 flex-col gap-1.25 max-md:flex-1">
            <Label htmlFor={ids + name}>{t(`analytics.export.${name}`)}</Label>
            <Input
              id={ids + name}
              type="date"
              max={daysAgo(0)}
              value={value}
              onChange={(e) => set(e.target.value)}
              aria-invalid={problem ? true : undefined}
              aria-describedby={`${ids}hint`}
            />
          </div>
        ))}
        <Button
          type="submit"
          className="max-md:w-full"
          busy={making}
          disabled={problem !== null}
        >
          {t(making ? 'analytics.export.making' : 'analytics.export.make')}
        </Button>
      </form>

      <div className="text-xs text-pretty text-muted">
        <p id={`${ids}about`}>{t(`analytics.export.about.${metric}`)}</p>
        <p
          id={`${ids}hint`}
          role={problem ? 'alert' : undefined}
          className={problem ? 'text-danger' : undefined}
        >
          {t(`analytics.export.${problem ?? 'days'}`)}
        </p>
      </div>

      {failure ? (
        <p role="alert" className="text-ui text-danger">
          {failure}
        </p>
      ) : making ? (
        <p role="status" className="text-ui text-pretty text-muted">
          {t('analytics.export.pending')}
        </p>
      ) : made?.status === 'failed' ? (
        <p role="alert" className="text-ui text-pretty text-danger">
          {t('analytics.export.failed')}
        </p>
      ) : (
        made?.downloadUrl && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-border-soft pt-4"
          >
            <p className="min-w-0 flex-1 basis-60 text-ui text-pretty text-body">
              {t(
                made.rowCount > 0
                  ? 'analytics.export.ready'
                  : 'analytics.export.empty',
                period,
              )}
            </p>
            <Button asChild variant="secondary" className="max-md:w-full">
              <a href={made.downloadUrl} download>
                <Download className="size-3.5" aria-hidden="true" />
                {t('analytics.export.download')}
              </a>
            </Button>
          </div>
        )
      )}
    </Card>
  );
}

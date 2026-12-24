import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { AnalyticsStats } from '../../../lib/api';
import { useFormat } from '../../../lib/format';
import { Card } from '@/components/ui/card';

interface Props {
  stats: AnalyticsStats | null;
  loading: boolean;
}

/** The figures of the day, side by side in one card. */
export function StatsCards({ stats, loading }: Props) {
  const { t } = useTranslation();
  const format = useFormat();
  const lastSeen = stats?.byType.reduce(
    (max, type) => Math.max(max, type.lastSeen),
    0,
  );

  return (
    <Card className="grid grid-cols-4 rounded-xl px-2 py-5 max-rail:grid-cols-2 max-rail:gap-y-5">
      <Figure
        label={t('analytics.stats.totalEvents')}
        value={loading ? '…' : format.number(stats?.totalEvents ?? 0)}
        note={t('analytics.stats.last24h')}
      />
      <Figure
        label={t('analytics.stats.uniqueTypes')}
        value={loading ? '…' : format.number(stats?.byType.length ?? 0)}
        note={t('analytics.stats.last24h')}
      />
      <Figure
        label={t('analytics.stats.lastEvent')}
        value={loading ? '…' : lastSeen ? format.time(lastSeen) : '—'}
      />
      <Figure
        label={t('analytics.stats.asOf')}
        value={loading || !stats ? '…' : format.time(stats.cachedAt)}
        note={
          stats && t(`analytics.stats.${stats.fromCache ? 'cached' : 'fresh'}`)
        }
      />
    </Card>
  );
}

function Figure(props: { label: string; value: string; note?: ReactNode }) {
  return (
    // `.stat-card` is an e2e hook.
    <div className="stat-card border-l border-border-soft px-4 first:border-l-0 max-rail:nth-3:border-l-0 max-md:px-3">
      <p className="text-xs text-muted">{props.label}</p>
      <p className="mt-1 text-xl font-semibold whitespace-nowrap text-heading tabular-nums max-md:text-lg">
        {props.value}
      </p>
      {props.note && <p className="mt-0.5 text-xs text-faint">{props.note}</p>}
    </div>
  );
}

import type { ExportMetric } from '../constants/metrics-export.constants';

export type ExportStatus = 'pending' | 'ready' | 'failed';

/** One export an admin asked for. */
export interface IMetricsExport {
  id: string;
  metric: ExportMetric;
  /** YYYY-MM-DD, both included. */
  firstDay: string;
  lastDay: string;
  status: ExportStatus;
  /** Once ready. */
  rowCount?: number;
  /** Id of the admin who asked. */
  createdBy: string;
  createdAt: Date;
  finishedAt?: Date;
  expireAt: Date;
}

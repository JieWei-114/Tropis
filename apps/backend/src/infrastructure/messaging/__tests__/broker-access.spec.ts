import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { listEventContracts } from '@tropis/contracts-events';
import { envKeysOf, ROLES } from '../../../config/env.validation';

const grants = readFileSync(
  join(__dirname, '../../../../../../infra/pulsar/access.txt'),
  'utf8',
)
  .replace(/#.*/g, '')
  .split('\n')
  .filter((line) => line.trim())
  .map((line) => {
    const [topic, role, actions] = line.trim().split(/\s+/);
    return { topic, role, actions: actions.split(',') };
  });

const may = (role: string, action: string) =>
  grants
    .filter((g) => g.role === role && g.actions.includes(action))
    .map((g) => g.topic)
    .sort();

describe('infra/pulsar/access.txt', () => {
  const topics = [...new Set(listEventContracts().map((c) => c.topic))].sort();
  const dead = topics.map((topic) => `${topic}-DLQ`);

  it('lets the worker read every event, and the admin role its dead letters', () => {
    expect(may('worker', 'consume')).toEqual([...topics, ...dead].sort());
    expect(may('admin', 'consume')).toEqual(dead);
    expect(may('admin', 'produce')).toEqual(['__health_probe__', ...topics]);
  });

  // Strangers reach this role: what it may publish, they may forge.
  it('lets the public role add tracking batches and nothing else', () => {
    expect(may('public', 'consume')).toEqual([]);
    expect(may('public', 'produce')).toEqual([
      '__health_probe__',
      'tracking-events',
    ]);
  });

  // PulsarToClickHouseJob and TrackingToLakeJob: refused, a job restarts for ever.
  it('lets the Flink jobs read their two topics and publish nothing', () => {
    expect(may('flink', 'consume')).toEqual([
      'analytics-events',
      'tracking-events',
    ]);
    expect(may('flink', 'produce')).toEqual([]);
  });

  it('names the roles that hold a broker token', () => {
    const holders = ROLES.filter((r) => envKeysOf(r).includes('PULSAR_TOKEN'));
    expect([...new Set(grants.map((g) => g.role))].sort()).toEqual(
      [...holders, 'flink'].sort(),
    );
  });
});

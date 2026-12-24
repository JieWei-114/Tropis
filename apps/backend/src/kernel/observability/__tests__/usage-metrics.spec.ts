import { Registry } from 'prom-client';
import {
  API_CLIENT_REQUESTS_METRIC,
  BoundedLabel,
  OTHER,
  usageMetrics,
} from '../usage-metrics';

describe('usage metrics', () => {
  it('names the first values and counts the rest together', () => {
    const label = new BoundedLabel(2);

    expect(['a', 'b', 'c', 'a', 'd'].map((v) => label.of(v))).toEqual([
      'a',
      'b',
      OTHER,
      'a',
      OTHER,
    ]);
  });

  it('counts signed calls per key and route', async () => {
    const registry = new Registry();

    usageMetrics.apiClientRequest('ak_1', '/v1/track', 'allowed', registry);
    usageMetrics.apiClientRequest('ak_1', '/v1/track', 'limited', registry);

    const metric = await registry
      .getSingleMetric(API_CLIENT_REQUESTS_METRIC)!
      .get();
    expect(metric.values.map((v) => v.labels)).toEqual([
      { client: 'ak_1', route: '/v1/track', outcome: 'allowed' },
      { client: 'ak_1', route: '/v1/track', outcome: 'limited' },
    ]);
  });
});

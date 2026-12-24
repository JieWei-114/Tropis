import { getHeapStatistics } from 'node:v8';
import { Registry } from 'prom-client';
import { HEAP_LIMIT_METRIC, heapLimitGauge } from '../metrics.module';

describe('heapLimitGauge', () => {
  it('reports the V8 heap limit, the ceiling an OOM is measured against, registered once', async () => {
    // Arrange
    const registry = new Registry();

    // Act
    heapLimitGauge(registry);
    heapLimitGauge(registry);
    const metric = await registry.getSingleMetric(HEAP_LIMIT_METRIC)?.get();

    // Assert
    expect(metric?.values[0]?.value).toBe(getHeapStatistics().heap_size_limit);
  });
});

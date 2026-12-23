import { register } from 'prom-client';
import {
  CAPABILITY_CALLS_METRIC,
  CAPABILITY_DURATION_METRIC,
  measured,
} from '../capability-metrics';
import { CapabilityUnavailableError } from '../failure-class';

class Adapter {
  #secret = 'private state';
  onModuleInit = jest.fn().mockResolvedValue(undefined);
  read(key: string): Promise<string> {
    return Promise.resolve(`${key}: ${this.#secret}`);
  }
  refuse(): Promise<void> {
    return Promise.reject(new Error('bad input'));
  }
  lose(): Promise<void> {
    return Promise.reject(new CapabilityUnavailableError('test'));
  }
  isAvailable(): boolean {
    return true;
  }
  health(): Promise<string> {
    return Promise.resolve('up');
  }
}

const values = async (name: string) =>
  (await register.getSingleMetric(name)!.get()).values;

describe('measured', () => {
  beforeEach(() => register.resetMetrics());

  it('counts each call by outcome and times it', async () => {
    const port = measured('test', 'memory', new Adapter());

    await expect(port.read('k')).resolves.toBe('k: private state');
    await expect(port.refuse()).rejects.toThrow('bad input');
    await expect(port.lose()).rejects.toBeInstanceOf(
      CapabilityUnavailableError,
    );

    const base = { capability: 'test', adapter: 'memory' };
    expect(
      (await values(CAPABILITY_CALLS_METRIC)).map((v) => v.labels),
    ).toEqual([
      { ...base, operation: 'read', outcome: 'ok' },
      { ...base, operation: 'refuse', outcome: 'error' },
      { ...base, operation: 'lose', outcome: 'unavailable' },
    ]);
    expect(
      (await values(CAPABILITY_DURATION_METRIC)).filter(
        (v) =>
          (v as { metricName?: string }).metricName ===
          `${CAPABILITY_DURATION_METRIC}_count`,
      ),
    ).toHaveLength(3);
  });

  it('leaves probes, lifecycle hooks and synchronous methods alone', async () => {
    const adapter = new Adapter();
    const port = measured('test', 'memory', adapter);

    await port.onModuleInit();
    await port.health();
    expect(port.isAvailable()).toBe(true);

    expect(adapter.onModuleInit).toHaveBeenCalled();
    expect(await values(CAPABILITY_CALLS_METRIC)).toEqual([]);
    expect(port).toBeInstanceOf(Adapter);
  });
});

import type { JobsPort } from '../../jobs/jobs.port';
import { isGlobalScope } from '../../../kernel/tenant/tenant.context';
import { OutboxSweepJob } from '../outbox-sweep.job';
import { OutboxSweepSchedule } from '../outbox-sweep.schedule';
import type { OutboxRelay } from '../outbox.relay';

describe('the outbox sweep', () => {
  afterEach(() => jest.useRealTimers());

  it('is enqueued once a minute however many schedulers run', async () => {
    jest.useFakeTimers({ now: new Date('2026-01-01T00:00:10Z') });
    const ids: string[] = [];
    const enqueue = jest.fn(
      (_q: string, _n: string, _d: object, opts: { jobId: string }) => {
        expect(isGlobalScope()).toBe(true);
        ids.push(opts.jobId);
        return Promise.resolve({ id: opts.jobId });
      },
    );
    const replica = () =>
      new OutboxSweepSchedule({ enqueue } as unknown as JobsPort);

    await replica().enqueue();
    jest.setSystemTime(new Date('2026-01-01T00:00:50Z'));
    await replica().enqueue();
    jest.setSystemTime(new Date('2026-01-01T00:01:00Z'));
    await replica().enqueue();

    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it('leaves a missed minute to the next one', async () => {
    const enqueue = jest.fn().mockRejectedValue(new Error('redis down'));
    await expect(
      new OutboxSweepSchedule({ enqueue } as unknown as JobsPort).enqueue(),
    ).resolves.toBeUndefined();
  });

  it('fails the job when the sweep fails, so it is retried', async () => {
    const sweep = jest.fn().mockRejectedValue(new Error('mongo down'));
    await expect(
      new OutboxSweepJob({ sweep } as unknown as OutboxRelay).process(),
    ).rejects.toThrow('mongo down');
  });
});

import type { JobsPort } from '../../jobs/jobs.port';
import { OutboxSweepJob } from '../outbox-sweep.job';
import { OutboxSweepSchedule } from '../outbox-sweep.schedule';
import type { OutboxService } from '../outbox.service';

describe('the outbox sweep', () => {
  afterEach(() => jest.useRealTimers());

  it('is enqueued once a minute however many schedulers run', async () => {
    jest.useFakeTimers({ now: new Date('2026-01-01T00:00:10Z') });
    const ids: string[] = [];
    const enqueue = jest.fn(
      (
        tenant: null,
        _q: string,
        _n: string,
        _d: object,
        opts: { jobId: string },
      ) => {
        expect(tenant).toBeNull();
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

  it('gives a failed sweep up, so an outage does not queue one a minute', async () => {
    const deadLetterExhausted = jest
      .fn()
      .mockRejectedValue(new Error('mongo down'));
    await expect(
      new OutboxSweepJob({
        deadLetterExhausted,
      } as unknown as OutboxService).process(),
    ).resolves.toBeUndefined();
  });
});

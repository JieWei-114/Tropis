import { isGlobalScope } from '../../../kernel/tenant/tenant.context';
import {
  attachJobScope,
  detachJobScope,
  JOB_TENANT_FIELD,
  runInJobScope,
} from '../job-tenant';
import { processWithTrace } from '../job-trace';

describe('job tenant scope', () => {
  it('round-trips the scope through object job data only', () => {
    const data = attachJobScope({ a: 1 }, { scope: 'global' });
    expect(data).toEqual({ a: 1, [JOB_TENANT_FIELD]: { scope: 'global' } });
    expect(detachJobScope(data)).toEqual({
      data: { a: 1 },
      scope: { scope: 'global' },
    });
    expect(() => attachJobScope('text', { scope: 'global' })).toThrow(
      TypeError,
    );
  });

  it('rejects a malformed tenant id in the job data', () => {
    expect(() =>
      detachJobScope({
        [JOB_TENANT_FIELD]: { scope: 'tenant', tenantId: 'bad id!' },
      }),
    ).toThrow(expect.objectContaining({ code: 'TENANT_INVALID' }) as Error);
  });

  it('runs an attempt of no tenant in the global scope', async () => {
    await expect(
      runInJobScope({ scope: 'global' }, () =>
        Promise.resolve(isGlobalScope()),
      ),
    ).resolves.toBe(true);
  });

  it('fails an attempt whose data carries no scope', async () => {
    const fn = jest.fn();
    await expect(
      processWithTrace(
        'bullmq',
        'notification',
        { id: 'j1', name: 'n', data: { a: 1 }, attemptsMade: 0 },
        fn,
      ),
    ).rejects.toMatchObject({ code: 'TENANT_REQUIRED' });
    expect(fn).not.toHaveBeenCalled();
  });
});

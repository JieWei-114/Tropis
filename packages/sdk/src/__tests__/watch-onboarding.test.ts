import {
  Code,
  ConnectError,
  createClient,
  createRouterTransport,
} from '@connectrpc/connect';
import { describe, expect, it, vi } from 'vitest';
import { createAdminApi } from '../admin';
import type { AdminSdk } from '../client/index';
import { UserAdminService } from '../gen/user/admin/v1/user_admin_pb';

type Answer = string[] | ConnectError;

/** The admin api over a server that answers each watch with the next answer. */
function adminAnswering(answers: Answer[], refresh = vi.fn()) {
  const watch = vi.fn(async function* () {
    const answer = answers.shift() ?? [];
    if (answer instanceof ConnectError) throw answer;
    for (const status of answer) {
      yield {
        workflowId: 'w',
        userId: 'u1',
        status,
        ...(status !== 'RUNNING' && { closeTime: { seconds: 1n } }),
      };
    }
  });
  const transport = createRouterTransport(({ service }) =>
    service(UserAdminService, { watchOnboarding: watch }),
  );
  const users = createClient(UserAdminService, transport);
  const api = createAdminApi({ users } as AdminSdk, refresh);
  const statuses = async () => {
    const seen: string[] = [];
    for await (const run of api.watchOnboarding('u1')) seen.push(run.status);
    return seen;
  };
  return { watch, refresh, statuses };
}

const unauthenticated = () => new ConnectError('expired', Code.Unauthenticated);

describe('watchOnboarding', () => {
  it('follows the run over a stream the server ended, telling each change once', async () => {
    const t = adminAnswering([['RUNNING'], ['RUNNING', 'COMPLETED']]);
    expect(await t.statuses()).toEqual(['RUNNING', 'COMPLETED']);
    expect(t.watch).toHaveBeenCalledTimes(2);
  });

  it('refreshes an expired token once, and gives up when that did not help', async () => {
    const refresh = vi.fn().mockResolvedValue('fresh');
    const ok = adminAnswering([unauthenticated(), ['COMPLETED']], refresh);
    expect(await ok.statuses()).toEqual(['COMPLETED']);

    const refused = adminAnswering(
      [unauthenticated(), unauthenticated()],
      refresh,
    );
    await expect(refused.statuses()).rejects.toMatchObject({
      code: Code.Unauthenticated,
    });
    expect(refused.watch).toHaveBeenCalledTimes(2);
  });

  it('passes any other error on', async () => {
    const t = adminAnswering([new ConnectError('no run', Code.NotFound)]);
    await expect(t.statuses()).rejects.toMatchObject({ code: Code.NotFound });
    expect(t.refresh).not.toHaveBeenCalled();
  });
});

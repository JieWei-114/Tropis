import type { HandlerContext } from '@connectrpc/connect';
import { validateSync } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import type { RpcAuthzService } from '../../../transport/rpc/rpc-authz.service';
import { ApiKeyAdminRpcController } from '../controllers/api-key-admin.rpc.controller';
import { CreateApiKeyRpcDto } from '../dto/api-key-rpc.dto';
import type { IApiKey } from '../interfaces/api-key.interface';
import type { ApiKeyService } from '../services/api-key.service';

const KEY: IApiKey = {
  id: 'ak_1',
  name: 'Partner',
  scopes: ['tracking:write'],
  status: 'active',
  createdBy: 'admin-1',
  createdAt: new Date(0),
};

describe('ApiKeyAdminRpcController', () => {
  const keys = {
    list: jest.fn(),
    create: jest.fn(),
    rotate: jest.fn(),
    revoke: jest.fn(),
  };
  const controller = new ApiKeyAdminRpcController(
    keys as unknown as ApiKeyService,
    {
      caller: () => ({ sub: 'admin-1', tenantId: 'acme' }),
    } as unknown as RpcAuthzService,
  );
  const ctx = {} as HandlerContext;

  it("acts on the caller's own tenant", async () => {
    keys.list.mockResolvedValue([KEY, { ...KEY, status: 'revoked' }]);
    const res = await controller.listApiKeys({} as never, ctx);
    expect(keys.list).toHaveBeenCalledWith('acme');
    expect(res.keys?.map((k) => k.status)).toEqual(['active', 'revoked']);
  });

  it('returns the secret of a new key, which 0 days leaves without an expiry', async () => {
    keys.create.mockResolvedValue({ key: KEY, secret: 's' });
    const res = await controller.createApiKey(
      {
        name: 'Partner',
        scopes: KEY.scopes,
        expiresInDays: 0,
        requestsPerMinute: 50,
      } as never,
      ctx,
    );
    expect(keys.create).toHaveBeenCalledWith(
      'acme',
      {
        name: 'Partner',
        scopes: KEY.scopes,
        expiresInDays: undefined,
        requestsPerMinute: 50,
      },
      'admin-1',
    );
    expect(res).toMatchObject({ key: { id: 'ak_1' }, secret: 's' });
  });

  it("rotates and revokes in the caller's tenant, as the caller", async () => {
    keys.rotate.mockResolvedValue({ key: KEY, secret: 's2' });
    keys.revoke.mockResolvedValue({ ...KEY, status: 'revoked' });
    const rotated = await controller.rotateApiKey(
      { id: 'ak_0', overlapHours: 24 } as never,
      ctx,
    );
    const revoked = await controller.revokeApiKey({ id: 'ak_0' } as never, ctx);
    expect(keys.rotate).toHaveBeenCalledWith('acme', 'ak_0', 24, 'admin-1');
    expect(keys.revoke).toHaveBeenCalledWith('acme', 'ak_0', 'admin-1');
    expect(rotated).toMatchObject({ key: { id: 'ak_1' }, secret: 's2' });
    expect(revoked.status).toBe('revoked');
  });

  it.each([
    [{ scopes: [] }, 'scopes'],
    [{ scopes: ['everything'] }, 'scopes'],
    [{ name: '' }, 'name'],
    [{ expiresInDays: -1 }, 'expiresInDays'],
    [{ requestsPerMinute: -1 }, 'requestsPerMinute'],
  ])('refuses a new key with %j', (bad, field) => {
    const dto = plainToInstance(CreateApiKeyRpcDto, {
      name: 'Partner',
      scopes: ['tracking:write'],
      expiresInDays: 30,
      requestsPerMinute: 0,
      ...bad,
    });
    expect(validateSync(dto).map((e) => e.property)).toEqual([field]);
  });
});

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
  const keys = { list: jest.fn(), create: jest.fn() };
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
      { name: 'Partner', scopes: KEY.scopes, expiresInDays: 0 } as never,
      ctx,
    );
    expect(keys.create).toHaveBeenCalledWith(
      'acme',
      { name: 'Partner', scopes: KEY.scopes, expiresInDays: undefined },
      'admin-1',
    );
    expect(res).toMatchObject({ key: { id: 'ak_1' }, secret: 's' });
  });

  it.each([
    [{ scopes: [] }, 'scopes'],
    [{ scopes: ['everything'] }, 'scopes'],
    [{ name: '' }, 'name'],
    [{ expiresInDays: -1 }, 'expiresInDays'],
  ])('refuses a new key with %j', (bad, field) => {
    const dto = plainToInstance(CreateApiKeyRpcDto, {
      name: 'Partner',
      scopes: ['tracking:write'],
      expiresInDays: 30,
      ...bad,
    });
    expect(validateSync(dto).map((e) => e.property)).toEqual([field]);
  });
});

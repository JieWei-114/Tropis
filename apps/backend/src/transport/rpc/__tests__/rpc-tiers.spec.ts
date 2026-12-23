import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DiscoveryModule, DiscoveryService, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { UserAdminService } from '../../../gen/user/admin/v1/user_admin_pb';
import { UserInternalService } from '../../../gen/user/internal/v1/user_internal_pb';
import { UserService } from '../../../gen/user/v1/user_pb';
import { RpcHandlerIndex } from '../rpc-handler-index';
import { RpcService, tierOf } from '../rpc-service.decorator';

describe('tierOf', () => {
  it.each([
    [UserService, 'public'],
    [UserAdminService, 'admin'],
    [UserInternalService, 'internal'],
  ])('reads the tier of %p from its package', (service, tier) => {
    expect(tierOf(service)).toBe(tier);
  });
});

describe('RpcHandlerIndex', () => {
  it('refuses a served method without a handler, but not a deprecated one', async () => {
    @Injectable()
    @RpcService(UserService)
    class Empty {}
    const module = await Test.createTestingModule({
      imports: [DiscoveryModule],
      providers: [Empty],
    }).compile();
    const build = () =>
      new RpcHandlerIndex(module.get(DiscoveryService), new Reflector(), {
        getOrThrow: () => 1,
        get: () => 1,
      } as unknown as ConfigService);

    const missing = /no handler for (.*)$/
      .exec(
        (() => {
          try {
            build();
            return '';
          } catch (err) {
            return (err as Error).message;
          }
        })(),
      )?.[1]
      .split(', ');

    const live = UserService.methods.filter((m) => !m.deprecated);
    expect(missing).toEqual(live.map((m) => m.localName));
    expect(missing).not.toContain('findAll');
  });
});

import { Controller, Get, type Type } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { Public } from '../../decorators/public.decorator';
import { Authorize } from '../authorize.decorator';
import { HttpAccessCheck } from '../http-access-check';

@Controller('ok')
class Stated {
  @Get('a')
  @Public()
  open(): void {}

  @Get('b')
  @Authorize('user', 'read')
  guarded(): void {}

  helper(): void {}
}

@Controller('silent')
class Silent {
  @Get()
  forgotten(): void {}
}

@Controller('both')
class Both {
  @Get()
  @Public()
  @Authorize('user', 'read')
  confused(): void {}
}

const boot = async (controller: Type<unknown>) => {
  const module = await Test.createTestingModule({
    imports: [DiscoveryModule],
    controllers: [controller],
    providers: [HttpAccessCheck],
  }).compile();
  return module.init();
};

describe('HttpAccessCheck', () => {
  it('boots when every route states who may call it', async () => {
    await expect((await boot(Stated)).close()).resolves.toBeUndefined();
  });

  it.each([
    [Silent, 'Silent.forgotten declares neither @Authorize nor @Public'],
    [Both, 'Both.confused declares both @Authorize and @Public'],
  ])('stops the boot for %p', async (controller, message) => {
    await expect(boot(controller)).rejects.toThrow(message);
  });
});

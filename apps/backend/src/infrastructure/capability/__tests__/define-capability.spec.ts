import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { adapter, defineCapability } from '../define-capability';

const PORT = Symbol('PORT');
const CONNECTION = Symbol('CONNECTION');
const SELECTOR = 'DEFINE_CAPABILITY_SPEC_ADAPTER';

interface Port {
  who(): Promise<string>;
}
const port = (name: string): Port => ({ who: () => Promise.resolve(name) });

/** A capability of two technologies, one of which needs a connection. */
function capability(connection: unknown = 'wire') {
  const opened = jest.fn(() => connection);
  @Module({
    providers: [{ provide: CONNECTION, useFactory: opened }],
    exports: [CONNECTION],
  })
  class ConnectionModule {}
  @Global()
  @Module({})
  class SpecModule {}
  const definition = defineCapability<Port, 'wired' | 'plain' | 'disabled'>({
    module: SpecModule,
    capability: 'spec',
    token: PORT,
    selector: SELECTOR,
    fallback: 'wired',
    adapters: {
      wired: adapter({
        connection: ConnectionModule,
        inject: [CONNECTION],
        create: (_config, wire: string | null) => port(`wired on ${wire}`),
      }),
      plain: adapter({ create: () => port('plain') }),
      disabled: adapter({ create: () => port('disabled') }),
    },
  });
  return { opened, definition };
}

async function resolve(
  definition: ReturnType<typeof capability>['definition'],
) {
  const app = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
      definition,
    ],
  }).compile();
  return app.get<Port>(PORT);
}

describe('defineCapability', () => {
  afterEach(() => delete process.env[SELECTOR]);

  it('provides the fallback adapter on its connection when nothing is selected', async () => {
    const { definition, opened } = capability();
    const found = await resolve(definition);
    await expect(found.who()).resolves.toBe('wired on wire');
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it('opens no connection for an adapter that was not selected', async () => {
    process.env[SELECTOR] = 'plain';
    const { definition, opened } = capability();
    const found = await resolve(definition);
    await expect(found.who()).resolves.toBe('plain');
    expect(opened).not.toHaveBeenCalled();
  });

  it('refuses a name that is no adapter instead of falling back', async () => {
    process.env[SELECTOR] = 'typo';
    await expect(resolve(capability().definition)).rejects.toThrow(SELECTOR);
  });

  // A connection that could not be opened is the adapter's to report as down;
  // only one nobody provides is a mistake in the wiring.
  it('gives the adapter a null connection, and fails on a missing one', async () => {
    const found = await resolve(capability(null).definition);
    await expect(found.who()).resolves.toBe('wired on null');

    const { definition } = capability();
    await expect(resolve({ ...definition, imports: [] })).rejects.toThrow(
      /no module provides/,
    );
  });
});

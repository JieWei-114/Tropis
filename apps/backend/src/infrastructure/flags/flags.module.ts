import { DynamicModule, Module } from '@nestjs/common';
import { adapter, defineCapability } from '../capability';
import { DefaultFlagsAdapter } from './adapters/defaults/default-flags.adapter';
import { FlagdFlagsAdapter } from './adapters/flagd/flagd-flags.adapter';
import { FLAGS, type FlagsAdapterName, type FlagsPort } from './flags.port';

/** Provides FLAGS (FlagsPort), adapter chosen by FLAGS_ADAPTER. */
@Module({})
export class FlagsModule {
  private static root?: DynamicModule;

  static forRoot(): DynamicModule {
    return (FlagsModule.root ??= defineCapability<FlagsPort, FlagsAdapterName>({
      module: FlagsModule,
      capability: 'flags',
      token: FLAGS,
      selector: 'FLAGS_ADAPTER',
      fallback: 'defaults',
      adapters: {
        flagd: adapter({
          measured: false,
          create: (config) =>
            new FlagdFlagsAdapter(config.getOrThrow<string>('FLAGS_FILE')),
        }),
        defaults: adapter({
          measured: false,
          create: () => new DefaultFlagsAdapter(),
        }),
      },
    }));
  }
}

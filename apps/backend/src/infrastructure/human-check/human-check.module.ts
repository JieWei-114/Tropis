import { DynamicModule, Module } from '@nestjs/common';
import { adapter, defineCapability } from '../capability';
import { DisabledHumanCheckAdapter } from './adapters/disabled/disabled-human-check.adapter';
import { TurnstileHumanCheckAdapter } from './adapters/turnstile/turnstile-human-check.adapter';
import {
  HUMAN_CHECK,
  type HumanCheckAdapterName,
  type HumanCheckPort,
} from './human-check.port';

/** Provides HUMAN_CHECK (HumanCheckPort), adapter chosen by HUMAN_CHECK_ADAPTER. */
@Module({})
export class HumanCheckModule {
  private static root?: DynamicModule;

  static forRoot(): DynamicModule {
    return (HumanCheckModule.root ??= defineCapability<
      HumanCheckPort,
      HumanCheckAdapterName
    >({
      module: HumanCheckModule,
      capability: 'human-check',
      token: HUMAN_CHECK,
      selector: 'HUMAN_CHECK_ADAPTER',
      fallback: 'disabled',
      adapters: {
        turnstile: adapter({
          create: (config) =>
            new TurnstileHumanCheckAdapter(
              config.getOrThrow<string>('TURNSTILE_SECRET_KEY'),
            ),
        }),
        disabled: adapter({
          measured: false,
          create: () => new DisabledHumanCheckAdapter(),
        }),
      },
    }));
  }
}

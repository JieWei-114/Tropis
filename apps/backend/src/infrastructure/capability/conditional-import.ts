import { Module, type DynamicModule, type Type } from '@nestjs/common';
import { secretsLoaded } from '../secrets/secrets-env';

@Module({})
class NotSelected {}

/**
 * Imports `module` only when the `variable` adapter selector (read once the
 * secrets are loaded, never at import time) names `adapter`:
 * defineCapability uses it for the connection behind one adapter.
 */
export async function importWhenSelected(
  variable: string,
  fallback: string,
  adapter: string,
  module: Type<unknown> | DynamicModule,
): Promise<DynamicModule> {
  await secretsLoaded();
  const selected = process.env[variable] || fallback;
  return selected === adapter ? asDynamic(module) : { module: NotSelected };
}

function asDynamic(module: Type<unknown> | DynamicModule): DynamicModule {
  return 'module' in module ? module : { module };
}

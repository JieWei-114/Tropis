import type {
  DynamicModule,
  InjectionToken,
  ModuleMetadata,
  Provider,
  Type,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { selectAdapter } from './adapter-selection';
import { measured } from './capability-metrics';
import { importWhenSelected } from './conditional-import';

/** One way to provide a capability. Build it with adapter(). */
export interface AdapterDefinition<Port> {
  /**
   * The module that opens the connection the adapter runs on, imported only
   * when the adapter is selected: no role opens one its configuration does
   * not use. An adapter whose connection nobody shares opens it in `create`.
   */
  readonly connection?: Type<unknown> | DynamicModule;
  /** What `create` receives after the config, in this order. */
  readonly inject?: readonly InjectionToken[];
  /**
   * False when the calls are not to be counted here: there is no backing
   * system (a log, the environment), or the adapter measures a part itself.
   */
  readonly measured?: boolean;
  create(config: ConfigService, ...deps: unknown[]): Port;
}

/** Types `create` by what `inject` names; adds nothing at run time. */
export function adapter<Port, Deps extends unknown[] = []>(
  definition: Omit<AdapterDefinition<Port>, 'create'> & {
    create(config: ConfigService, ...deps: Deps): Port;
  },
): AdapterDefinition<Port> {
  return definition as unknown as AdapterDefinition<Port>;
}

export interface CapabilityDefinition<Port, Name extends string> {
  /** The class forRoot() belongs to. */
  module: Type<unknown>;
  /** The `capability` label of the metrics. */
  capability: string;
  /** What the port is injected by. */
  token: InjectionToken;
  /** The environment variable that names the adapter. */
  selector: string;
  /** The adapter when the variable is unset. */
  fallback: Name;
  adapters: Readonly<Record<Name, AdapterDefinition<Port>>>;
  /** Provided and exported next to the port, e.g. its health indicator. */
  exports?: Provider[];
  /** Provided next to the port and kept inside the module. */
  providers?: Provider[];
  imports?: ModuleMetadata['imports'];
}

const tokenOf = (provider: Provider): InjectionToken =>
  typeof provider === 'function' ? provider : provider.provide;

/**
 * The module of a capability with a choice of adapters: the same wiring for
 * each of them. It reads the selector, imports the connection of the selected
 * adapter alone, creates that adapter, and counts and times its calls.
 */
export function defineCapability<Port extends object, Name extends string>(
  definition: CapabilityDefinition<Port, Name>,
): DynamicModule {
  const { selector, fallback, capability } = definition;
  const names = Object.keys(definition.adapters) as Name[];
  const tokens = [
    ...new Set(names.flatMap((n) => definition.adapters[n].inject ?? [])),
  ];
  return {
    module: definition.module,
    imports: [
      ...(definition.imports ?? []),
      ...names.flatMap((name) => {
        const { connection } = definition.adapters[name];
        return connection
          ? [importWhenSelected(selector, fallback, name, connection)]
          : [];
      }),
    ],
    providers: [
      {
        provide: definition.token,
        inject: [
          ConfigService,
          ...tokens.map((token) => ({ token, optional: true })),
        ],
        useFactory: (config: ConfigService, ...found: unknown[]): Port => {
          const name = selectAdapter(
            selector,
            config.get<string>(selector),
            names,
            fallback,
          );
          const chosen = definition.adapters[name];
          const deps = (chosen.inject ?? []).map((token) => {
            // Null is an answer (a connection that could not be opened, which
            // the adapter reports as down); undefined is a wiring mistake.
            const dep = found[tokens.indexOf(token)];
            if (dep === undefined) {
              throw new Error(
                `${selector}=${name} needs ${String(token)}, which no module provides`,
              );
            }
            return dep;
          });
          const port = chosen.create(config, ...deps);
          return name === 'disabled' || chosen.measured === false
            ? port
            : measured(capability, name, port);
        },
      },
      ...(definition.providers ?? []),
      ...(definition.exports ?? []),
    ],
    exports: [definition.token, ...(definition.exports ?? []).map(tokenOf)],
  };
}

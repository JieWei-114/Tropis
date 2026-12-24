import { unwatchFile, watchFile } from 'node:fs';
import type { OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { FlagdProvider } from '@openfeature/flagd-provider';
import { OpenFeature, ProviderEvents } from '@openfeature/server-sdk';
import { trace } from '@opentelemetry/api';
import { createLogger } from '../../../../kernel/observability/logger';
import { FLAG_CATALOG, type FlagName } from '../../flags.catalog';
import type { FlagSubject, FlagsPort } from '../../flags.port';

const logger = createLogger('flags');

/** Our provider's name in the OpenFeature API, which is one per process. */
const DOMAIN = 'tropis';

/** What the provider reports, e.g. that a changed file is not valid. */
const providerLogger = {
  error: (msg: unknown) =>
    logger.error('flags-provider-error', 'Flag provider error', msg),
  warn: (msg: unknown) =>
    logger.warn('flags-provider-warning', 'Flag provider warning', {}, msg),
  info: () => undefined,
  debug: () => undefined,
};

/**
 * Flags in flagd's format, read from a file that is looked at again every five
 * seconds. In Kubernetes the file is a mounted ConfigMap, which the kubelet
 * updates within about a minute of the change.
 *
 * Through OpenFeature, so the flags can move to a flagd server or a vendor by
 * replacing the provider. Evaluated in this process: a flag asked on every
 * request must not cost a network call, nor fail with one.
 */
export class FlagdFlagsAdapter
  implements FlagsPort, OnModuleInit, OnApplicationShutdown
{
  private readonly client = OpenFeature.getClient(DOMAIN);

  constructor(private readonly file: string) {}

  async onModuleInit(): Promise<void> {
    this.client.addHandler(ProviderEvents.ConfigurationChanged, (event) =>
      logger.warn('flags-changed', 'Feature flags changed', {
        'feature_flag.keys': event?.flagsChanged ?? [],
      }),
    );
    // The provider reads the file, then starts to watch it, and what changed
    // in between it never notices. Node keeps one watcher per file, so one
    // started before the read is the one the provider joins.
    watchFile(this.file, () => undefined);
    try {
      await OpenFeature.setProviderAndWait(
        DOMAIN,
        new FlagdProvider(
          {
            resolverType: 'in-process',
            offlineFlagSourcePath: this.file,
          },
          providerLogger,
        ),
      );
    } catch (err) {
      logger.error(
        'flags-unreadable',
        'Feature flags cannot be read; every flag has its default until a restart',
        err,
        { 'file.path': this.file },
      );
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await OpenFeature.close();
    unwatchFile(this.file); // or it would keep the process running
  }

  async isOn(flag: FlagName, { tenantId }: FlagSubject): Promise<boolean> {
    const { value, variant, reason, errorMessage } =
      await this.client.getBooleanDetails(flag, FLAG_CATALOG[flag].fallback, {
        // What a gradual rollout is divided by: a tenant sees one side of it.
        targetingKey: tenantId,
        tenantId,
      });
    // On the span, so a trace shows why it went the way it did.
    trace.getActiveSpan()?.addEvent('feature_flag.evaluation', {
      'feature_flag.key': flag,
      'feature_flag.provider.name': 'flagd',
      'feature_flag.result.variant': variant ?? String(value),
      'feature_flag.result.reason': (reason ?? 'unknown').toLowerCase(),
      ...(errorMessage && { 'error.message': errorMessage }),
    });
    return value;
  }
}

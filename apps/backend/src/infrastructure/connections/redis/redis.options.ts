import type { ConfigService } from '@nestjs/config';
import type { RedisOptions } from 'ioredis';
import { verifiedTls } from '../tls';

/** Which of the two connections (redis.constants.ts). */
export type RedisRole = 'state' | 'cache';

/**
 * Where one role's Redis is and how to sign in to it (REDIS_<ROLE>_*). Every
 * client is built from this, the job queues' included, so a server that needs
 * TLS or an ACL user is never reached by half of them.
 */
export function redisEndpoint(
  config: ConfigService,
  role: RedisRole,
): Pick<RedisOptions, 'host' | 'port' | 'username' | 'password' | 'tls'> {
  const p = `REDIS_${role.toUpperCase()}_`;
  return {
    host: config.getOrThrow<string>(`${p}HOST`),
    port: config.getOrThrow<number>(`${p}PORT`),
    username: config.get<string>(`${p}USERNAME`) || undefined,
    password: config.get<string>(`${p}PASSWORD`) || undefined,
    ...(config.get<string>(`${p}TLS`) === 'true' && {
      tls: verifiedTls(
        config.get<string>('REDIS_TLS_CA'),
        config.get<string>('MTLS_DIR'),
      ),
    }),
  };
}

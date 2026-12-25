import { create, fromJson, toJson } from '@bufbuild/protobuf';
import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ConnectedSocket,
  MessageBody,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
  type OnGatewayConnection,
  type OnGatewayDisconnect,
} from '@nestjs/websockets';
import type { DefaultEventsMap, Namespace, Socket } from 'socket.io';
import {
  corsOriginFromEnv,
  corsOriginList,
} from '../../../config/cors.constants';
import {
  PresenceState,
  PresenceUpdateSchema,
  SetPresenceSchema,
} from '../../../gen/realtime/v1/realtime_pb';
import {
  RATE_LIMIT,
  type RateLimitPort,
} from '../../../infrastructure/ratelimit/ratelimit.port';
import {
  PRESENCE,
  PRESENCE_TTL_MS,
  type OnlineState,
  type PresencePort,
  type UserPresenceState,
} from '../../../infrastructure/realtime/realtime.port';
import {
  TOKEN_VERIFIER,
  bearerFromHeader,
  type Principal,
  type TokenVerifier,
} from '../../../kernel/auth/token-verifier.port';
import { isAppErrorLike } from '../../../kernel/errors/app-error';
import { defineKey, type TenantId } from '../../../kernel/keyspace';
import {
  createLogger,
  newTraceId,
  parseTraceparent,
} from '../../../kernel/observability';
import { AuthorizationService } from '../../http/authz/authorization.service';
import {
  DEFAULT_THROTTLER,
  namedThrottles,
} from '../../http/guards/throttle-limits';
import { addressBucket, clientAddressOf } from '../../pipeline/client-address';
import { RateLimitGate } from '../../pipeline/rate-limit';
import {
  RealtimeConnections,
  type OpenConnection,
} from '../services/realtime-connections.service';

/** Connection attempts per client address: global('ip', address). */
export const REALTIME_CONNECT_KEY = defineKey({
  capability: 'ratelimit',
  module: 'realtime',
  name: 'connect',
  version: 'v1',
});

/** Socket.IO namespace. */
export const PRESENCE_NAMESPACE = '/ws';

/**
 * Three refreshes fit in the time a connection keeps counting, so one that
 * fails takes nobody offline.
 */
export const PRESENCE_REFRESH_MS = PRESENCE_TTL_MS / 3;

/** Changes of one socket within this are written once: the last one wins. */
export const PRESENCE_SETTLE_MS = 250;

/** Largest message a client may send; a token and one enum fit many times. */
const MAX_MESSAGE_BYTES = 16 * 1024;

const STATE_NAMES = {
  active: PresenceState.ACTIVE,
  away: PresenceState.AWAY,
  offline: PresenceState.OFFLINE,
} as const;

/**
 * Allowed browser origins, from the validated config once the gateway is
 * constructed (after Vault secrets are merged); the environment before that.
 */
let allowedOrigins: ReadonlySet<string> | null = null;

function allowOrigin(
  origin: string | undefined,
  callback: (err: Error | null, allow?: boolean) => void,
): void {
  const allowed = allowedOrigins ?? new Set(corsOriginFromEnv());
  callback(null, !origin || allowed.has(origin));
}

export interface SocketData {
  principal?: Principal;
  connection?: OpenConnection;
  state?: OnlineState;
  settling?: NodeJS.Timeout;
}

type PresenceSocket = Socket<
  DefaultEventsMap,
  DefaultEventsMap,
  DefaultEventsMap,
  SocketData
>;
type PresenceNamespace = Namespace<
  DefaultEventsMap,
  DefaultEventsMap,
  DefaultEventsMap,
  SocketData
>;

/** This process's sockets that are shown who is online in a tenant. */
const viewers = (tenantId: TenantId): string => `viewers:${tenantId}`;

const updateJson = (snapshot: boolean, users: UserPresenceState[]) =>
  toJson(
    PresenceUpdateSchema,
    create(PresenceUpdateSchema, {
      snapshot,
      users: users.map(({ userId, state }) => ({
        userId,
        state: STATE_NAMES[state],
      })),
    }),
  );

/**
 * Presence over Socket.IO at /ws: the one thing here that goes both ways. A
 * client says whether its user is active or away (`presence.set`); those the
 * policy lets see it (`presence:list`) are told who is online: everyone at
 * first, then each change, and everyone again on every refresh, which also
 * corrects whatever got lost. Everything else the server has to say goes
 * over the event stream (RealtimeEventsController).
 *
 * The handshake runs the transport pipeline's steps in its order
 * (transport/pipeline/README.md); RealtimeConnections holds the socket to its
 * session afterwards.
 */
@Injectable()
@WebSocketGateway({
  cors: {
    origin: allowOrigin,
    credentials: true,
  },
  namespace: PRESENCE_NAMESPACE,
  maxHttpBufferSize: MAX_MESSAGE_BYTES,
})
export class PresenceGateway
  implements
    OnGatewayConnection,
    OnGatewayDisconnect,
    OnApplicationBootstrap,
    OnModuleDestroy
{
  @WebSocketServer() server: PresenceNamespace;

  private readonly logger = createLogger('presence');
  private readonly gate: RateLimitGate;
  /** The `default` throttle HTTP and RPC use, applied to connection attempts. */
  private readonly connectLimit: { limit: number; windowSeconds: number };
  private refresh?: NodeJS.Timeout;

  constructor(
    @Inject(TOKEN_VERIFIER) private readonly verifier: TokenVerifier,
    @Inject(PRESENCE) private readonly presence: PresencePort,
    @Inject(RATE_LIMIT) rateLimit: RateLimitPort,
    private readonly authorization: AuthorizationService,
    private readonly connections: RealtimeConnections,
    config: ConfigService,
  ) {
    this.gate = new RateLimitGate(rateLimit, 'websocket');
    const throttle = namedThrottles(config).find(
      (t) => t.name === DEFAULT_THROTTLER,
    )!;
    this.connectLimit = {
      limit: throttle.limit,
      windowSeconds: Math.max(1, Math.ceil(throttle.ttl / 1000)),
    };
    const configured = config.get<string>('CORS_ORIGIN');
    if (configured !== undefined) {
      allowedOrigins = new Set(corsOriginList(configured));
    }
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.presence.onChange((tenantId, change) => {
      this.server
        .to(viewers(tenantId))
        .emit('presence', updateJson(false, [change]));
    });
    this.refresh = setInterval(
      () => void this.refreshAll(),
      PRESENCE_REFRESH_MS,
    );
    this.refresh.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.refresh);
  }

  async handleConnection(client: PresenceSocket): Promise<void> {
    // The client's trace when it sent one, so the audit row and log line
    // join it.
    const { headers, auth, address: peer } = client.handshake;
    const traceId =
      parseTraceparent(first(headers?.traceparent))?.traceId ?? newTraceId();
    const forwarded = headers?.['x-forwarded-for'];
    const address = addressBucket(
      clientAddressOf(
        Array.isArray(forwarded) ? forwarded.join(',') : forwarded,
        peer,
      ),
    );
    let principal: Principal | undefined;
    try {
      // By address before the token costs any store read.
      await this.gate.check(
        [
          {
            key: REALTIME_CONNECT_KEY.global('ip', address),
            ...this.connectLimit,
          },
        ],
        { 'client.address': address, traceId },
      );
      const token =
        (auth?.token as string | undefined) ??
        bearerFromHeader(headers?.authorization);
      if (!token) return this.refuse(client, traceId, 'UNAUTHORIZED');
      principal = await this.verifier.verify(token);
      const allowed = await this.authorization.allows({
        subject: principal,
        resource: 'realtime',
        action: 'subscribe',
        transport: 'ws',
      });
      if (!allowed) return this.refuse(client, traceId, 'FORBIDDEN', principal);
      // It may have gone while its token was verified; its disconnect
      // handler already ran, so nothing kept now would ever be released.
      if (!client.connected) return;
      client.data.connection = this.connections.admit({
        transport: 'ws',
        principal,
        token,
        traceId,
        end: () => client.disconnect(true),
        onRolesChanged: (current) => this.showOnline(client, current),
      });
    } catch (err) {
      const code = isAppErrorLike(err) ? err.code : 'SERVICE_UNAVAILABLE';
      if (code === 'SERVICE_UNAVAILABLE') {
        this.logger.warn(
          'handshake-failed',
          'Realtime connection refused: it could not be checked',
          { traceId, 'user.id': principal?.userId },
          err,
        );
      }
      return this.refuse(client, traceId, code, principal);
    }
    client.data.principal = principal;
    // It may have said otherwise while its token was verified.
    client.data.state ??= 'active';
    await this.write(client);
    await this.showOnline(client, principal);
  }

  handleDisconnect(client: PresenceSocket): void {
    const { principal, connection, settling } = client.data;
    clearTimeout(settling);
    connection?.release();
    if (!principal) return;
    client.data.principal = undefined;
    this.presence
      .clear(principal.tenantId, principal.userId, client.id)
      .catch((err: unknown) => this.unavailable(err));
  }

  @SubscribeMessage('presence.set')
  onSetPresence(
    @ConnectedSocket() client: PresenceSocket,
    @MessageBody() body: unknown,
  ): void {
    let state: PresenceState;
    try {
      ({ state } = fromJson(SetPresenceSchema, body as never));
    } catch {
      return; // not the contract: nothing to set
    }
    if (state !== PresenceState.ACTIVE && state !== PresenceState.AWAY) return;
    client.data.state = state === PresenceState.ACTIVE ? 'active' : 'away';
    client.data.settling ??= setTimeout(() => {
      client.data.settling = undefined;
      void this.write(client);
    }, PRESENCE_SETTLE_MS);
  }

  /** Keeps this process's sockets counted, and its viewers' lists right. */
  async refreshAll(): Promise<void> {
    const sockets = [...this.server.sockets.values()];
    await Promise.all(sockets.map((socket) => this.write(socket)));
    const tenants = new Set(
      sockets.flatMap(({ data }) => data.principal?.tenantId ?? []),
    );
    for (const tenantId of tenants) {
      const room = viewers(tenantId);
      if (!this.server.adapter.rooms.has(room)) continue;
      const online = await this.online(tenantId);
      if (online) this.server.to(room).emit('presence', online);
    }
  }

  private async write(client: PresenceSocket): Promise<void> {
    const { principal, state } = client.data;
    if (!principal || !state) return;
    const { tenantId, userId } = principal;
    try {
      await this.presence.set(tenantId, userId, client.id, state);
      // It left while this was being written, so the clear came first.
      if (!client.connected) {
        await this.presence.clear(tenantId, userId, client.id);
      }
    } catch (err) {
      this.unavailable(err);
    }
  }

  /** Shows who is online to a user the policy lets see it, and only then. */
  private async showOnline(
    client: PresenceSocket,
    principal: Principal,
  ): Promise<void> {
    const room = viewers(principal.tenantId);
    const allowed = await this.authorization
      .allows({
        subject: principal,
        resource: 'presence',
        action: 'list',
        transport: 'ws',
      })
      .catch(() => false);
    if (!allowed) return void client.leave(room);
    await client.join(room);
    const online = await this.online(principal.tenantId);
    if (online) client.emit('presence', online);
  }

  private async online(tenantId: TenantId) {
    try {
      return updateJson(true, await this.presence.list(tenantId));
    } catch (err) {
      this.unavailable(err);
      return undefined;
    }
  }

  private unavailable(err: unknown): void {
    this.logger.warn(
      'presence-unavailable',
      'Presence could not be read or written; the next refresh corrects it',
      {},
      err,
    );
  }

  private refuse(
    client: PresenceSocket,
    traceId: string,
    reason: string,
    principal?: Principal,
  ): void {
    this.logger.info('handshake-refused', 'Realtime connection refused', {
      'error.code': reason,
      traceId,
      'user.id': principal?.userId,
      tenantId: principal?.tenantId,
    });
    this.connections.record({ transport: 'ws', traceId, principal }, reason);
    client.disconnect(true);
  }
}

const first = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value[0] : value;

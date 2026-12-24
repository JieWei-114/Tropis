import { Controller, Get, Headers, Inject, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import {
  FLAGS,
  assertFeatureOn,
  type FlagsPort,
} from '../../../infrastructure/flags/flags.port';
import {
  REALTIME_FEED,
  type FeedMessage,
  type FeedSubscription,
  type RealtimeFeed,
} from '../../../infrastructure/realtime/realtime.port';
import { roomsOf } from '../../../infrastructure/realtime/realtime.rooms';
import type { Principal } from '../../../kernel/auth/token-verifier.port';
import { bearerFromHeader } from '../../../kernel/auth/token-verifier.port';
import { AppError } from '../../../kernel/errors';
import { Authorize } from '../../http/authz/authorize.decorator';
import { CurrentUser } from '../../http/decorators/current-user.decorator';
import { getRequestId } from '../../http/middleware/correlation-id.middleware';
import {
  RealtimeConnections,
  type OpenConnection,
} from '../services/realtime-connections.service';

/**
 * Between two of these a client can tell a quiet stream from a dead one; the
 * SDK reconnects after missing two. Shorter than any proxy's idle timeout.
 */
export const HEARTBEAT_MS = 20_000;

/**
 * Unsent bytes at which a client counts as too slow. Its stream is ended
 * rather than buffered in this process; it reconnects and resumes.
 */
export const MAX_UNSENT_BYTES = 1024 * 1024;

/**
 * GET /api/realtime/events: what concerns the caller, as it happens, over
 * Server-Sent Events. One way, over plain HTTP, and resumable: every frame
 * carries its position in the tenant's feed, and a client that reconnects
 * with the last one as Last-Event-ID is given what it missed.
 *
 * The browser's own EventSource cannot send an Authorization header, and a
 * token in the URL ends up in access logs, so clients read the stream with
 * fetch (packages/sdk/src/realtime).
 */
@ApiTags('Realtime')
@ApiBearerAuth()
@Controller('realtime')
export class RealtimeEventsController {
  constructor(
    @Inject(REALTIME_FEED) private readonly feed: RealtimeFeed,
    private readonly connections: RealtimeConnections,
    @Inject(FLAGS) private readonly flags: FlagsPort,
  ) {}

  @Get('events')
  @Authorize('realtime', 'subscribe')
  @ApiOperation({
    summary: 'Realtime events of the signed-in user (text/event-stream)',
  })
  async events(
    @CurrentUser() principal: Principal,
    @Req() req: Request,
    @Res() res: Response,
    @Headers('last-event-id') lastEventId?: string,
  ): Promise<void> {
    await assertFeatureOn(this.flags, 'event-stream', principal.tenantId);
    // Gone while it was let in: 'close' has already fired, and what is taken
    // from here on would never be given back.
    if (res.destroyed) return;
    let subscription: FeedSubscription | undefined;
    let connection: OpenConnection | undefined = undefined;
    let heartbeat: NodeJS.Timeout | undefined = undefined;
    let closed = false;
    const close = () => {
      closed = true;
      clearInterval(heartbeat);
      subscription?.close();
      connection?.release();
    };
    res.once('close', close);

    // Held until the subscription stands: only then is it known whether the
    // answer is a stream or an error.
    let waiting: FeedMessage[] | null = [];
    const send = (frame: string) => {
      if (closed) return;
      res.write(frame);
      if (res.writableLength > MAX_UNSENT_BYTES) res.destroy();
    };
    const deliver = (message: FeedMessage) => {
      if (waiting) waiting.push(message);
      else send(`id: ${message.id}\ndata: ${message.data}\n\n`);
    };

    connection = this.connections.admit({
      transport: 'sse',
      principal,
      token: bearerFromHeader(req.headers.authorization)!,
      traceId: getRequestId(),
      end: () => res.end(),
      onRolesChanged: (current) => subscription?.setRooms(roomsOf(current)),
    });
    try {
      subscription = await this.feed.subscribe(
        principal.tenantId,
        { rooms: roomsOf(principal), after: lastEventId || undefined },
        deliver,
      );
    } catch (cause) {
      connection.release();
      throw new AppError('SERVICE_UNAVAILABLE', {
        detail: 'Realtime events are unavailable; retry with backoff',
        cause,
      });
    }
    if (closed) return close();

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      // Asks a buffering proxy (nginx) to pass each frame on at once.
      'X-Accel-Buffering': 'no',
    });
    // An id without data moves the client's position and dispatches nothing,
    // so a client whose tenant is busy with events it may not see still
    // resumes from where it was.
    const position = () => send(`id: ${subscription.position}\n\n`);
    const past = waiting;
    waiting = null;
    past.forEach(deliver);
    position();
    heartbeat = setInterval(position, HEARTBEAT_MS);
  }
}

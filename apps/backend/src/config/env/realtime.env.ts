import * as Joi from 'joi';

/** The client connections one process holds open (transport/realtime). */
export const realtimeEnv = {
  // Event streams and sockets together; the next one answers
  // SERVICE_UNAVAILABLE and the client retries, on another pod if there is
  // one. Each costs a file descriptor and some tens of kilobytes.
  REALTIME_MAX_CONNECTIONS: Joi.number().integer().min(1).default(10_000),
  // Of one user, so one account (or one leaking tab) cannot take them all.
  // The console opens two per browser, or per
  // tab where the tabs cannot share them (the SDK's one-per-browser.ts).
  REALTIME_MAX_CONNECTIONS_PER_USER: Joi.number().integer().min(1).default(20),
} satisfies Joi.SchemaMap;

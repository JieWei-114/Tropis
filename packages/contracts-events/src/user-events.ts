import type {
  UserCreatedJson,
  UserDeletedJson,
  UserErasedJson,
  UserUpdatedJson,
} from './gen/events/v1/user_pb';
import { EVENT_TYPES } from './event-types';
import { topicOf } from './registry';

/**
 * The user events: the topic the user unit publishes to through the outbox,
 * and the data of each type, generated from proto/events/v1/user.proto.
 * Consumers outside the user unit depend on this package only.
 */
export const USER_EVENTS_TOPIC = topicOf(EVENT_TYPES.USER_CREATED);

export type UserCreatedData = UserCreatedJson;
export type UserUpdatedData = UserUpdatedJson;
export type UserDeletedData = UserDeletedJson;
export type UserErasedData = UserErasedJson;
export type UserEventData =
  | UserCreatedData
  | UserUpdatedData
  | UserDeletedData
  | UserErasedData;

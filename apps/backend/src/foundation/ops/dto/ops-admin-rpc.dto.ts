import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  registerDecorator,
} from 'class-validator';
import { listEventContracts } from '@tropis/contracts-events';
import { isValidObjectId } from '../../../kernel/utils/object-id';

/** Request rules of tropis.ops.admin.v1.OpsAdminService. */

/** Page sizes are clamped by the handlers; this only rejects nonsense. */
export class DeadPageRpcDto {
  @IsInt()
  @Min(0)
  @Max(2_147_483_647)
  pageSize!: number;
}

/** The set case of the request's `target` oneof, as the generated code has it. */
export type OutboxTarget =
  | { case: 'id' | 'aggregateId'; value: string }
  | { case: undefined; value?: undefined };

function IsOutboxTarget(): PropertyDecorator {
  return (object, propertyName) =>
    registerDecorator({
      name: 'isOutboxTarget',
      target: object.constructor,
      propertyName: propertyName as string,
      validator: {
        validate: (target: OutboxTarget | undefined) =>
          target?.case === 'id'
            ? isValidObjectId(target.value)
            : target?.case === 'aggregateId' &&
              target.value !== '' &&
              target.value.length <= 256,
        defaultMessage: () =>
          'target must be the id of an outbox event, or an aggregate_id',
      },
    });
}

export class OutboxTargetRpcDto {
  @IsOutboxTarget()
  target!: OutboxTarget;
}

export class RedriveJobRpcDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  id!: string;
}

/**
 * The topics of the event contracts, so a typo is refused instead of making a
 * new topic on the broker.
 */
const TOPICS = [...new Set(listEventContracts().map((c) => c.topic))];

class DeadLettersRequest {
  @IsIn(TOPICS)
  topic!: string;

  @IsString()
  @Matches(/^[a-z0-9][a-z0-9-]{0,127}$/, {
    message: 'subscription must be a lower-case kebab-case name',
  })
  subscription!: string;
}

export class ListDeadMessagesRpcDto extends DeadLettersRequest {
  @IsInt()
  @Min(0)
  @Max(2_147_483_647)
  pageSize!: number;
}

/** One call answers within the RPC deadline, so a backlog takes several. */
export const REDRIVE_MESSAGES_MAX = 100;

export class RedriveMessagesRpcDto extends DeadLettersRequest {
  @IsInt()
  @Min(0)
  @Max(REDRIVE_MESSAGES_MAX)
  count!: number;
}

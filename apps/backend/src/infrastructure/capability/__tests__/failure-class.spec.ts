import { AppError } from '../../../kernel/errors/app-error';
import {
  CapabilityUnavailableError,
  classifyFailure,
  isInfraFailure,
} from '../failure-class';

function withCode(code: string): Error {
  return Object.assign(new Error('socket'), { code });
}

function named(name: string): Error {
  const err = new Error('driver');
  err.name = name;
  return err;
}

describe('classifyFailure', () => {
  it.each([
    ['an unavailable capability', new CapabilityUnavailableError('messaging')],
    ['a refused connection', withCode('ECONNREFUSED')],
    ['a reset connection', withCode('ECONNRESET')],
    ['a neo4j outage', withCode('ServiceUnavailable')],
    ['a MongoDB server selection timeout', named('MongoServerSelectionError')],
    ['an ioredis retry exhaustion', named('MaxRetriesPerRequestError')],
    ['an ioredis closed connection', new Error('Connection is closed.')],
    ['an open circuit breaker', named('CircuitBreakerOpenError')],
    ['SERVICE_UNAVAILABLE', new AppError('SERVICE_UNAVAILABLE')],
    ['GATEWAY_TIMEOUT', new AppError('GATEWAY_TIMEOUT')],
  ])('classifies %s as infra', (_what, err) => {
    // Arrange / Act / Assert
    expect(classifyFailure(err)).toBe('infra');
  });

  it('finds an infra failure in the cause chain', () => {
    // Arrange
    const err = new Error('insert failed', { cause: withCode('ETIMEDOUT') });

    // Act / Assert
    expect(isInfraFailure(err)).toBe(true);
    expect(classifyFailure(err)).toBe('infra');
  });

  it.each([
    ['a validation error', AppError.validation([])],
    ['TENANT_REQUIRED', new AppError('TENANT_REQUIRED')],
    ['NOT_FOUND', new AppError('NOT_FOUND')],
  ])('classifies %s as permanent', (_what, err) => {
    expect(classifyFailure(err)).toBe('permanent');
  });

  it.each([
    ['a plain error', new Error('boom')],
    ['RATE_LIMITED', new AppError('RATE_LIMITED')],
    ['a string', 'boom'],
    ['undefined', undefined],
  ])('classifies %s as transient', (_what, err) => {
    expect(classifyFailure(err)).toBe('transient');
  });
});

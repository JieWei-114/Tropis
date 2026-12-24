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

const classes = (errs: unknown[]) => errs.map(classifyFailure);

describe('classifyFailure', () => {
  it('classifies an unreachable dependency as infra, also in the cause chain', () => {
    const outages = [
      new CapabilityUnavailableError('messaging'),
      withCode('ECONNREFUSED'),
      named('MongoServerSelectionError'),
      new Error('Connection is closed.'),
      new AppError('SERVICE_UNAVAILABLE'),
      new AppError('GATEWAY_TIMEOUT'),
      new Error('insert failed', { cause: withCode('ETIMEDOUT') }),
    ];
    expect(classes(outages)).toEqual(outages.map(() => 'infra'));
    expect(isInfraFailure(outages.at(-1))).toBe(true);
  });

  it('classifies work that is itself wrong as permanent', () => {
    const wrong = [
      AppError.validation([]),
      new AppError('TENANT_REQUIRED'),
      new AppError('NOT_FOUND'),
    ];
    expect(classes(wrong)).toEqual(wrong.map(() => 'permanent'));
  });

  it('classifies anything else as transient', () => {
    const other = [
      new Error('boom'),
      new AppError('RATE_LIMITED'),
      'boom',
      undefined,
    ];
    expect(classes(other)).toEqual(other.map(() => 'transient'));
  });
});

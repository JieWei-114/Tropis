import {
  BadRequestException,
  ConflictException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { Code, ConnectError } from '@connectrpc/connect';
import { AppError } from '../../../kernel/errors';
import { CapabilityDisabledError } from '../../../infrastructure/capability';
import {
  BadRequestSchema,
  ErrorInfoSchema,
} from '../../../gen/google/rpc/error_details_pb';
import { errorMessage, mapRpcError, toConnectError } from '../rpc-errors';

const info = (err: ConnectError) => err.findDetails(ErrorInfoSchema)[0];

describe('toConnectError', () => {
  it('passes a ConnectError through, adding ErrorInfo for its code', () => {
    const err = new ConnectError('nope', Code.PermissionDenied);
    const mapped = toConnectError(err);
    expect(mapped).toBe(err);
    expect(mapped.rawMessage).toBe('nope');
    expect(info(mapped)).toMatchObject({
      reason: 'FORBIDDEN',
      domain: 'tropis',
    });
  });

  it('keeps an ErrorInfo a handler already attached', () => {
    const err = new ConnectError('gone', Code.NotFound, undefined, [
      {
        desc: ErrorInfoSchema,
        value: { reason: 'USER_NOT_FOUND', domain: 'tropis' },
      },
    ]);
    const mapped = toConnectError(err);
    expect(mapped.findDetails(ErrorInfoSchema)).toHaveLength(1);
    expect(info(mapped)?.reason).toBe('USER_NOT_FOUND');
  });

  it.each([
    [new BadRequestException('bad'), Code.InvalidArgument],
    [new NotFoundException('missing'), Code.NotFound],
    [new ConflictException('dup'), Code.AlreadyExists],
    [new HttpException('slow down', 429), Code.ResourceExhausted],
    [new HttpException('teapot', 418), Code.InvalidArgument],
    [new HttpException('broken', 500), Code.Internal],
  ])('maps %p to the matching status code', (err, code) => {
    expect(toConnectError(err).code).toBe(code);
  });

  it('uses the catalog rpc code of an AppError, with its metadata and retryability', () => {
    const err = toConnectError(
      new AppError('USER_LAST_ADMIN', { metadata: { tenant: 'acme' } }),
    );
    expect(err.code).toBe(Code.FailedPrecondition);
    expect(err.rawMessage).toBe(
      'The last admin of a tenant cannot be removed.',
    );
    expect(info(err)?.metadata).toEqual({ tenant: 'acme', retryable: 'false' });

    const down = toConnectError(new AppError('SERVICE_UNAVAILABLE'));
    expect(down.code).toBe(Code.Unavailable);
    expect(info(down)?.metadata.retryable).toBe('true');
  });

  it('maps a disabled capability to Unimplemented, not retryable', () => {
    const err = toConnectError(new CapabilityDisabledError('graph', 'read'));
    expect(err.code).toBe(Code.Unimplemented);
    expect(info(err)).toMatchObject({
      reason: 'CAPABILITY_DISABLED',
      metadata: { retryable: 'false' },
    });
  });

  it('turns validation message arrays into google.rpc.BadRequest', () => {
    const err = toConnectError(
      new BadRequestException({
        message: ['email must be an email', 'property extra should not exist'],
      }),
    );
    expect(err.code).toBe(Code.InvalidArgument);
    expect(err.rawMessage).toBe('One or more fields are invalid.');
    expect(info(err)?.reason).toBe('VALIDATION_FAILED');
    expect(err.findDetails(BadRequestSchema)[0].fieldViolations).toEqual([
      expect.objectContaining({
        field: 'email',
        description: 'email must be an email',
      }),
      expect.objectContaining({
        field: 'extra',
        description: 'property extra should not exist',
      }),
    ]);
  });

  it('maps anything else to INTERNAL without leaking its message', () => {
    const mapped = mapRpcError(new Error('mongo down at 10.0.0.5'));
    expect(mapped.unexpected).toBe(true);
    expect(mapped.error).toMatchObject({
      code: Code.Internal,
      rawMessage: 'An internal error occurred.',
    });
    expect(info(mapped.error)?.reason).toBe('INTERNAL');
    expect(mapped.error.cause).toBeInstanceOf(Error);
    expect(toConnectError('weird').rawMessage).toBe(
      'An internal error occurred.',
    );
  });
});

describe('errorMessage', () => {
  it('strips the code prefix ConnectError adds to .message', () => {
    const err = new ConnectError('Invalid credentials', Code.Unauthenticated);
    expect(err.message).not.toBe('Invalid credentials');
    expect(errorMessage(err)).toBe('Invalid credentials');
    expect(errorMessage(new Error('x'))).toBe('x');
    expect(errorMessage(42)).toBe('42');
  });
});

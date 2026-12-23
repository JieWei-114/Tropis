import { createContextValues, type UnaryRequest } from '@connectrpc/connect';
import {
  RPC_SERVICE_CALLER,
  RPC_SERVICE_CALLER_TENANTS,
  serviceCallers,
  serviceIdentityInterceptor,
  type ServiceCaller,
} from '../interceptors/service-identity.interceptor';

const GUARDED = 'tropis.user.internal.v1.UserInternalService';
const BILLING = 'b'.repeat(32);
const REPORTS = 'r'.repeat(32);

const request = (service: string, headers: Record<string, string> = {}) =>
  ({
    service: { typeName: service },
    header: new Headers(headers),
    contextValues: createContextValues(),
  }) as unknown as UnaryRequest;

describe('serviceIdentityInterceptor', () => {
  let callers: ServiceCaller[];
  const next = jest.fn().mockResolvedValue('handled');
  const run = (req: UnaryRequest) =>
    serviceIdentityInterceptor(() => callers, new Set([GUARDED]))(next)(req);

  beforeEach(() => {
    callers = [
      { name: 'billing', token: BILLING, tenants: ['acme'] },
      { name: 'reports', token: REPORTS, tenants: '*' },
    ];
    next.mockClear();
  });

  it.each([
    ['billing', BILLING],
    ['reports', REPORTS],
  ])('passes %s with its own token and names it', async (name, token) => {
    const req = request(GUARDED, { 'x-service-token': token });
    await expect(run(req)).resolves.toBe('handled');
    expect(req.contextValues.get(RPC_SERVICE_CALLER)).toBe(name);
  });

  it("hands the caller's tenants to the tenant check", async () => {
    const req = request(GUARDED, { 'x-service-token': BILLING });
    await run(req);
    expect(req.contextValues.get(RPC_SERVICE_CALLER_TENANTS)).toEqual(['acme']);
  });

  it.each<Record<string, string>>([
    {},
    { 'x-service-token': 'wrong' },
    { 'x-service-token': BILLING.slice(1) },
  ])('refuses a missing or wrong token (%p)', async (headers) => {
    await expect(run(request(GUARDED, headers))).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(next).not.toHaveBeenCalled();
  });

  it('disables the guarded services when no caller is configured', async () => {
    callers = [];
    await expect(
      run(request(GUARDED, { 'x-service-token': '' })),
    ).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' });
    expect(next).not.toHaveBeenCalled();
  });

  it('leaves health and other unguarded services alone', async () => {
    await expect(run(request('grpc.health.v1.Health'))).resolves.toBe(
      'handled',
    );
  });
});

describe('serviceCallers', () => {
  it('takes one caller per SERVICE_CALLER_TOKENS entry, ignoring SERVICE_TOKEN', () => {
    expect(
      serviceCallers(
        JSON.stringify({
          billing: { token: BILLING, tenants: ['acme'] },
          reports: { token: REPORTS, tenants: '*' },
        }),
        'shared-token',
      ),
    ).toEqual([
      { name: 'billing', token: BILLING, tenants: ['acme'] },
      { name: 'reports', token: REPORTS, tenants: '*' },
    ]);
  });

  it('marks the legacy "<caller>": "<token>" form as unbound, any tenant', () => {
    expect(serviceCallers(JSON.stringify({ billing: BILLING }), '')).toEqual([
      { name: 'billing', token: BILLING, tenants: '*', unbound: true },
    ]);
  });

  it('falls back to SERVICE_TOKEN as the unbound caller "shared" while the map is empty', () => {
    expect(serviceCallers('', REPORTS)).toEqual([
      { name: 'shared', token: REPORTS, tenants: '*', unbound: true },
    ]);
    expect(serviceCallers(undefined, '')).toEqual([]);
  });
});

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

const LOOKUP = 'GetUserByEmail';

const request = (
  service: string,
  headers: Record<string, string> = {},
  method = LOOKUP,
) =>
  ({
    service: { typeName: service },
    method: { name: method },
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
      {
        name: 'billing',
        token: BILLING,
        tenants: ['acme'],
        methods: [`${GUARDED}/${LOOKUP}`],
      },
      {
        name: 'reports',
        token: REPORTS,
        tenants: '*',
        methods: [`${GUARDED}/*`],
      },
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

  // Reproduces the gap: a token proved who called, and any caller could then
  // call every internal method.
  it("refuses a method outside the caller's list, under the caller's name", async () => {
    const req = request(GUARDED, { 'x-service-token': BILLING }, 'DeleteUser');
    await expect(run(req)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(next).not.toHaveBeenCalled();
    expect(req.contextValues.get(RPC_SERVICE_CALLER)).toBe('billing');
  });

  it('takes `<service>/*` as every method of that service', async () => {
    const headers = { 'x-service-token': REPORTS };
    await expect(run(request(GUARDED, headers, 'DeleteUser'))).resolves.toBe(
      'handled',
    );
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
          billing: { token: BILLING, tenants: ['acme'], methods: ['a.B/C'] },
          reports: { token: REPORTS, tenants: '*', methods: ['a.B/*'] },
        }),
        'shared-token',
      ),
    ).toEqual([
      {
        name: 'billing',
        token: BILLING,
        tenants: ['acme'],
        methods: ['a.B/C'],
      },
      { name: 'reports', token: REPORTS, tenants: '*', methods: ['a.B/*'] },
    ]);
  });

  it('marks the legacy "<caller>": "<token>" form as unbound, any tenant and method', () => {
    expect(serviceCallers(JSON.stringify({ billing: BILLING }), '')).toEqual([
      {
        name: 'billing',
        token: BILLING,
        tenants: '*',
        methods: '*',
        unbound: true,
      },
    ]);
  });

  it('falls back to SERVICE_TOKEN as the unbound caller "shared" while the map is empty', () => {
    expect(serviceCallers('', REPORTS)).toEqual([
      {
        name: 'shared',
        token: REPORTS,
        tenants: '*',
        methods: '*',
        unbound: true,
      },
    ]);
    expect(serviceCallers(undefined, '')).toEqual([]);
  });
});

import { toTenantId } from '../../../kernel/keyspace';
import { TrinoWarehouseAdapter } from '../adapters/trino/trino-warehouse.adapter';

const ACME = toTenantId('acme');
const URL = 'http://trino:8080';
const NEXT = `${URL}/v1/statement/q1/1`;
const READ = {
  table: 'gold.signup_funnel',
  columns: ['day', 'users'],
  dayColumn: 'day',
  firstDay: '2026-01-01',
  lastDay: '2026-01-31',
  limit: 10,
};

describe('TrinoWarehouseAdapter', () => {
  const trino = new TrinoWarehouseAdapter({ url: URL, user: 'tropis' });
  const fetched = jest.spyOn(globalThis, 'fetch');
  const answer = (page: object, status = 200) =>
    fetched.mockResolvedValueOnce(Response.json(page, { status }));
  const calls = () =>
    fetched.mock.calls.map(([url, init]) => [init?.method ?? 'GET', url]);

  beforeEach(() => fetched.mockReset());
  afterAll(() => fetched.mockRestore());

  it("reads the pages of the tenant's own rows to the end", async () => {
    answer({ nextUri: NEXT });
    answer({ data: [['2026-01-01', 3]], nextUri: `${NEXT}0` });
    answer({ data: [['2026-01-02', 5]] });

    await expect(trino.read(ACME, READ)).resolves.toEqual([
      ['2026-01-01', 3],
      ['2026-01-02', 5],
    ]);
    expect(fetched.mock.calls[0][1]?.body).toBe(
      "SELECT day, users FROM gold.signup_funnel WHERE tenant_id = 'acme' " +
        "AND day BETWEEN DATE '2026-01-01' AND DATE '2026-01-31' " +
        'ORDER BY 1, 2 LIMIT 10',
    );
    expect(calls().map(([method]) => method)).toEqual(['POST', 'GET', 'GET']);
  });

  it.each([
    ['a table', { table: 'gold.x; DROP TABLE y' }],
    ['a column', { columns: ["day' OR '1'='1"] }],
    ['a day', { firstDay: "2026-01-01' OR true --" }],
  ])('sends nothing when %s is not what it should be', async (_what, bad) => {
    await expect(trino.read(ACME, { ...READ, ...bad })).rejects.toThrow(
      'Invalid warehouse read',
    );
    expect(fetched).not.toHaveBeenCalled();
  });

  it('ends the query in Trino when the caller gives up', async () => {
    const stop = new AbortController();
    answer({ nextUri: NEXT });
    fetched.mockImplementationOnce(() => {
      stop.abort(new Error('the job was stopped'));
      return Promise.reject(new Error('aborted'));
    });
    fetched.mockResolvedValueOnce(new Response(null, { status: 204 }));

    await expect(trino.read(ACME, READ, stop.signal)).rejects.toThrow(
      'the job was stopped',
    );
    expect(calls().at(-1)).toEqual(['DELETE', NEXT]);
  });

  // The job waits for a lake that is off, and gives up on a wrong query.
  it('tells an engine that is away from a query it refuses', async () => {
    const away = { name: 'CapabilityUnavailableError' };
    fetched.mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(trino.read(ACME, READ)).rejects.toMatchObject(away);
    answer({}, 503);
    await expect(trino.read(ACME, READ)).rejects.toMatchObject(away);
    answer({ error: { errorName: 'TABLE_NOT_FOUND', message: 'gold.x' } });
    await expect(trino.read(ACME, READ)).rejects.toThrow('TABLE_NOT_FOUND');
    answer({}, 401);
    await expect(trino.read(ACME, READ)).rejects.toThrow('HTTP 401');
  });

  it('is not healthy while it starts', async () => {
    answer({ starting: true });
    await expect(trino.health()).resolves.toMatchObject({ status: 'down' });
    answer({ starting: false });
    await expect(trino.health()).resolves.toMatchObject({ status: 'up' });
  });
});

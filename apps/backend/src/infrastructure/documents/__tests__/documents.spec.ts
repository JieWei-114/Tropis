import { MongooseDocumentsAdapter } from '../adapters/mongoose/mongoose-documents.adapter';

describe('MongooseDocumentsAdapter', () => {
  it('reports up only when the open connection answers ping', async () => {
    const command = jest.fn().mockResolvedValue({ ok: 1 });
    const open = new MongooseDocumentsAdapter({ db: { command } } as never);
    await expect(open.health()).resolves.toEqual({
      status: 'up',
      adapter: 'mongodb',
    });
    expect(command).toHaveBeenCalledWith({ ping: 1 });
    const closed = new MongooseDocumentsAdapter({ db: undefined } as never);
    await expect(closed.health()).resolves.toMatchObject({ status: 'down' });
  });
});

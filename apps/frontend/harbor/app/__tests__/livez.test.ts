import { describe, expect, it } from 'vitest';
import { GET } from '../api/livez/route';

describe('liveness route', () => {
  it('answers 200 without rendering a page', async () => {
    const res = GET();
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('ok');
  });
});

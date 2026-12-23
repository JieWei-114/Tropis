import { expect, it } from 'vitest';
import { createFormat } from '../format';

it('writes times the way the chosen language does', () => {
  const at = new Date(2026, 0, 2, 15, 4, 5);
  expect(createFormat('en').time(at)).toMatch(/3:04:05\sPM/);
  expect(createFormat('zh').time(at)).toBe('15:04:05');
  expect(createFormat('en').minute(at)).toBe('15:04');
  expect(createFormat('en').zone).not.toBe('');
});

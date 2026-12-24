import { expect, it } from 'vitest';
import { createFormat } from '../format';

it('writes times the way the chosen language does', () => {
  const at = new Date(2026, 0, 2, 15, 4, 5);
  expect(createFormat('en').time(at)).toMatch(/3:04:05\sPM/);
  expect(createFormat('zh').time(at)).toBe('15:04:05');
  expect(createFormat('en').minute(at)).toBe('15:04');
  expect(createFormat('en').zone).not.toBe('');
});

// Reproduces the gap: March 3 of last year read like March 3 of this one.
it('names the year of a day that is not in this one', () => {
  const { day, dateTime } = createFormat('en');
  const year = new Date().getFullYear();
  expect(day(`${year}-03-03`)).not.toContain(String(year));
  expect(day(`${year - 1}-03-03`)).toContain(String(year - 1));
  expect(dateTime(new Date(year - 1, 2, 3))).toContain(String(year - 1));
});

import {
  calculateDaysOverdue,
  getChileTodayString,
  toDateOnlyString,
} from './date.util';

describe('Chilean calendar dates', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it.each([
    ['2025-01-01T02:59:59Z', '2024-12-31'],
    ['2025-01-01T03:00:00Z', '2025-01-01'],
    ['2025-07-01T03:59:59Z', '2025-06-30'],
    ['2025-07-01T04:00:00Z', '2025-07-01'],
  ])('uses the Santiago calendar at %s', (instant, expected) => {
    jest.useFakeTimers().setSystemTime(new Date(instant));
    expect(getChileTodayString()).toBe(expected);
  });

  it('preserves date columns and counts calendar days across daylight saving changes', () => {
    expect(toDateOnlyString(new Date('2025-09-06'))).toBe('2025-09-06');
    expect(calculateDaysOverdue('2025-09-06', '2025-09-08')).toBe(2);
    expect(calculateDaysOverdue('2025-09-09', '2025-09-08')).toBe(0);
  });
});

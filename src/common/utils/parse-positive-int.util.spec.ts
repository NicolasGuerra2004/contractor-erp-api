import { parsePositiveInt } from './parse-positive-int.util';

describe('parsePositiveInt', () => {
  it.each([
    '',
    '0',
    '1.5',
    '1e3',
    '+1',
    '-1',
    ' 3',
    '4 ',
    '0x10',
    '2147483648',
    '9'.repeat(400),
  ])('rejects %s', (input) => {
    expect(parsePositiveInt(input)).toBeNull();
  });

  it.each([
    ['001', 1],
    ['2147483647', 2147483647],
  ] as const)('accepts %s', (input, expected) => {
    expect(parsePositiveInt(input)).toBe(expected);
  });
});

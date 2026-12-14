import { cleanRut, validateChileanRut } from './rut.util';

describe('cleanRut', () => {
  it('removes punctuation and normalizes a lowercase k verifier', () => {
    expect(cleanRut('12.345.678-k')).toBe('12345678-K');
  });
});

describe('validateChileanRut', () => {
  it.each(['12.345.678-5', '11.111.111-1', '10.000.013-K'])(
    'accepts valid RUT %s',
    (rut) => {
      expect(validateChileanRut(rut)).toBe(true);
    },
  );

  it.each(['12.345.678-4', '10.000.013-0', '12.345.678'])(
    'rejects invalid RUT %s',
    (rut) => {
      expect(validateChileanRut(rut)).toBe(false);
    },
  );

  it.each(['', 'abc', '12.3A4-5', '123456-K'])(
    'rejects malformed RUT %s',
    (rut) => {
      expect(validateChileanRut(rut)).toBe(false);
    },
  );
});

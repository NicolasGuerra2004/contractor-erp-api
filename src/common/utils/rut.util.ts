export function cleanRut(rut: string): string {
  const sanitized = rut.replace(/[^0-9kK]/g, '').toUpperCase();
  if (sanitized.length < 2) return sanitized;
  const body = sanitized.slice(0, -1);
  const dv = sanitized.slice(-1);
  return `${body}-${dv}`;
}

export function validateChileanRut(rut: string): boolean {
  if (!rut || typeof rut !== 'string') return false;
  const normalized = cleanRut(rut);
  if (!/^\d{7,8}-[0-9K]$/.test(normalized)) return false;

  const [body, dv] = normalized.split('-');
  let sum = 0;
  let multiplier = 2;

  for (let i = body.length - 1; i >= 0; i--) {
    sum += Number(body[i]) * multiplier;
    multiplier = multiplier === 7 ? 2 : multiplier + 1;
  }

  const remainder = 11 - (sum % 11);
  const expectedDv =
    remainder === 11 ? '0' : remainder === 10 ? 'K' : String(remainder);

  return dv === expectedDv;
}
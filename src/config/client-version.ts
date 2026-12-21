import type { RequestHandler } from 'express';

export const versionPattern = /^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/;

export function meetsMinimum(value: string | undefined, minimum: string) {
  if (!value || !versionPattern.test(value)) return false;
  const required = minimum.split('.').map(Number);
  for (const [i, part] of value.split('.').entries()) {
    const difference = Number(part) - required[i];
    if (difference !== 0) return difference > 0;
  }
  return true;
}

// This is a compatibility gate. Authentication and optimistic locks are independent.
export function clientVersionGate(minimum: string): RequestHandler {
  if (!versionPattern.test(minimum))
    throw Error('Invalid minimum client version');
  return (req, res, next) => {
    if (
      req.method === 'OPTIONS' ||
      (req.method === 'GET' && req.path === '/') ||
      meetsMinimum(req.get('X-ERP-Client-Version'), minimum)
    )
      return next();
    res.set('Cache-Control', 'no-store').status(426).json({
      code: 'CLIENT_UPDATE_REQUIRED',
      minimum,
      message: 'Actualiza Contractor ERP para continuar.',
    });
  };
}

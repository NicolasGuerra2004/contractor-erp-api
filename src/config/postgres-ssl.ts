// Both the TypeORM CLI (raw environment) and Nest (validated settings) use this policy.
export function postgresSsl(
  enabled: string | boolean = false,
  ca?: string,
  environment?: string,
) {
  const value = String(enabled).toLowerCase();
  if (environment === 'production' && value !== 'true') {
    throw new Error('DB_SSL=true is required in production');
  }
  if (value === 'false') return false;
  if (value !== 'true') throw new Error('DB_SSL must be true or false');
  return {
    rejectUnauthorized: true,
    ...(ca?.trim() && { ca: ca.replace(/\\n/g, '\n') }),
  };
}

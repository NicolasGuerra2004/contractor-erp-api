// Both the TypeORM CLI and Nest must use the environment pinned by Start-Local.
export function localOnly(env = process.env) {
  if (env.ERP_LOCAL_ONLY !== '1') return false;
  if (
    env.NODE_ENV !== 'development' ||
    env.DB_HOST !== '127.0.0.1' ||
    env.DB_PORT !== '5432' ||
    env.DB_SSL !== 'false' ||
    !env.DB_NAME ||
    Object.keys(env).some((key) =>
      /^(B2_|PGHOST|PGSERVICE|DATABASE_URL)/i.test(key),
    )
  ) {
    throw new Error('Configuración incompatible con el modo local aislado.');
  }
  return true;
}

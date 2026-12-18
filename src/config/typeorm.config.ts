import { config } from 'dotenv';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { localOnly } from './environment-guard';
import { postgresSsl } from './postgres-ssl';

if (
  !localOnly() &&
  process.env.NODE_ENV !== 'production' &&
  process.env.ERP_RESTORE_TEST !== '1'
)
  config({ quiet: true });

export default new DataSource({
  type: 'postgres',
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT ?? 5432),
  username: process.env.DB_USERNAME,
  password: process.env.DB_PASSWORD,
  ssl: postgresSsl(
    process.env.DB_SSL,
    process.env.DB_SSL_CA,
    process.env.NODE_ENV,
  ),
  database: process.env.DB_NAME,
  entities: [join(__dirname, '..', '**', '*.entity.{ts,js}')],
  migrations: [join(__dirname, '..', 'database', 'migrations', '*.{ts,js}')],
  synchronize: false,
  migrationsRun: false,
});

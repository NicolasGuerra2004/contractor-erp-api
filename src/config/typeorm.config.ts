import { config } from 'dotenv';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { postgresSsl } from './postgres-ssl';

config({ quiet: true });

export default new DataSource({
  type: 'postgres',
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT ?? 5432),
  username: process.env.DB_USERNAME,
  password: process.env.DB_PASSWORD,
  ssl: postgresSsl(process.env.DB_SSL, process.env.DB_SSL_CA),
  database: process.env.DB_NAME,
  entities: [join(__dirname, '..', '**', '*.entity.{ts,js}')],
  migrations: [join(__dirname, '..', 'database', 'migrations', '*.{ts,js}')],
  synchronize: false,
});

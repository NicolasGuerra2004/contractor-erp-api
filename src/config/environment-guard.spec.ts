import { createDocumentStorage } from '../files/b2-storage';
import { LocalDocumentStorage } from '../files/document-storage';
import { localOnly } from './environment-guard';

const local: NodeJS.ProcessEnv = {
  ERP_LOCAL_ONLY: '1',
  NODE_ENV: 'development',
  DB_HOST: '127.0.0.1',
  DB_PORT: '5432',
  DB_NAME: 'synthetic',
  DB_SSL: 'false',
};

it('uses the local storage provider in isolated development', () => {
  expect(localOnly(local)).toBe(true);
  expect(createDocumentStorage(local)).toBeInstanceOf(LocalDocumentStorage);
});

it.each([
  { NODE_ENV: 'production' },
  { DB_HOST: 'external.invalid' },
  { DB_PORT: '5433' },
  { DB_SSL: 'true' },
  { B2_BUCKET: 'synthetic' },
  { PGHOSTADDR: '192.0.2.1' },
  { DATABASE_URL: 'postgresql://external.invalid' },
])('rejects incompatible settings before opening a connection (%j)', (extra) => {
  expect(() => createDocumentStorage({ ...local, ...extra })).toThrow(
    'modo local aislado',
  );
});

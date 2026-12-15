import { S3Client } from '@aws-sdk/client-s3';
import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { AddressInfo } from 'node:net';
import { buffer } from 'node:stream/consumers';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApi } from '../src/config/api.config';
import source from '../src/config/typeorm.config';
import { B2DocumentStorage } from '../src/files/b2-storage';
import { DocumentStorage } from '../src/files/document-storage';
import { inventory } from '../src/files/inventory';

describe('Private B2 documents with a local S3 endpoint (e2e)', () => {
  if (source.options.type !== 'postgres')
    throw new Error('PostgreSQL required');
  const database = 'erp_storage_' + randomUUID().replaceAll('-', '');
  const server = new DataSource({
    ...source.options,
    database: 'postgres',
    entities: [],
    migrations: [],
    installExtensions: false,
  });
  const db = new DataSource({ ...source.options, database });
  let created = false;
  let app: INestApplication<App>;
  let api: ReturnType<typeof request>;
  let auth: string;
  let clientId: string;
  let storage: B2DocumentStorage;
  let sheet = 1;
  let reads = 0;
  let failPut = false;
  let isPublic = false;
  let beforePut: (() => Promise<void>) | undefined;
  const objects = new Map<string, Buffer>();
  const pdf = Buffer.from('%PDF-1.7 test');
  const prefix = '/api/v1/';
  const bucket = 'test-bucket';
  const s3 = createServer((req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    const key = url.pathname.slice(bucket.length + 2);
    const params = url.searchParams;
    res.setHeader('Content-Type', 'application/xml');
    if (
      !req.headers.authorization?.startsWith('AWS4-HMAC-SHA256 ') ||
      !url.pathname.startsWith('/' + bucket) ||
      req.headers['x-amz-acl']
    ) {
      res.writeHead(403).end();
    } else if (params.has('acl')) {
      const extra = isPublic
        ? '<Grant><Grantee><URI>AllUsers</URI></Grantee><Permission>READ</Permission></Grant>'
        : '';
      res.end(
        `<AccessControlPolicy><Owner><ID>owner</ID></Owner><AccessControlList><Grant><Grantee><ID>owner</ID></Grantee><Permission>FULL_CONTROL</Permission></Grant>${extra}</AccessControlList></AccessControlPolicy>`,
      );
    } else if (params.has('list-type')) {
      // One result per page to exercise continuation tokens.
      const keys = [...objects.keys()].filter((k) =>
        k.startsWith(params.get('prefix')!),
      );
      const page = Number(params.get('continuation-token') ?? 0);
      const name = keys[page];
      const more = keys.length > page + 1;
      const contents = name
        ? `<Contents><Key>${name}</Key><Size>${objects.get(name)!.length}</Size><LastModified>2025-01-01T00:00:00Z</LastModified></Contents>`
        : '';
      const next = more
        ? `<NextContinuationToken>${page + 1}</NextContinuationToken>`
        : '';
      res.end(
        `<ListBucketResult><IsTruncated>${more}</IsTruncated>${contents}${next}</ListBucketResult>`,
      );
    } else if (
      req.method === 'PUT' &&
      req.headers['content-type'] === 'application/pdf' &&
      !failPut
    ) {
      void buffer(req)
        .then(async (bytes) => {
          await beforePut?.();
          objects.set(key, bytes);
          res.end();
        })
        .catch(() => res.writeHead(500).end());
    } else if (req.method === 'GET') {
      reads++;
      if (!objects.has(key)) {
        res.writeHead(404).end('<Error><Code>NoSuchKey</Code></Error>');
      } else {
        res.setHeader('Content-Type', 'application/pdf');
        res.end(objects.get(key));
      }
    } else {
      res
        .writeHead(403)
        .end(
          '<Error><Code>AccessDenied</Code><Message>private diagnostic</Message></Error>',
        );
    }
  });

  beforeAll(async () => {
    s3.listen(0, '127.0.0.1');
    await once(s3, 'listening');
    storage = new B2DocumentStorage(
      new S3Client({
        endpoint: 'http://127.0.0.1:' + (s3.address() as AddressInfo).port,
        region: 'test-region',
        forcePathStyle: true,
        maxAttempts: 1,
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
        credentials: {
          accessKeyId: randomUUID(),
          secretAccessKey: randomUUID(),
        },
      }),
      bucket,
    );
    await server.initialize();
    await server.query(`CREATE DATABASE "${database}"`);
    created = true;
    await db.initialize();
    await db.runMigrations();
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(getDataSourceToken())
      .useValue(db)
      .overrideProvider(DocumentStorage)
      .useValue(storage)
      .compile();
    app = module.createNestApplication();
    const email = 'storage@example.com';
    const password = randomUUID();
    app.get(ConfigService).set('ADMIN_EMAIL', email);
    app.get(ConfigService).set('ADMIN_PASSWORD', password);
    configureApi(app);
    await app.init();
    api = request(app.getHttpServer());
    const login = await api
      .post(prefix + 'auth/login')
      .send({ email, password })
      .expect(201);
    auth = 'Bearer ' + login.body.token;
    const client = await api
      .post(prefix + 'clients')
      .set('Authorization', auth)
      .send({ name: 'Test', rut: '12.345.678-5' })
      .expect(201);
    clientId = client.body.id;
  }, 30000);

  afterEach(() => {
    failPut = false;
    isPublic = false;
    beforePut = undefined;
  });

  afterAll(async () => {
    try {
      await app?.close();
      if (db.isInitialized) await db.destroy();
      if (created) await server.query(`DROP DATABASE "${database}"`);
    } finally {
      s3.close();
      if (server.isInitialized) await server.destroy();
    }
  }, 15000);

  async function project(): Promise<string> {
    const result = await api
      .post(prefix + 'projects')
      .set('Authorization', auth)
      .send({
        client_id: clientId,
        sheet: sheet++,
        title: 'Test',
        date: '2025-01-01',
        total_net: 100,
      })
      .expect(201);
    return result.body.id;
  }
  const upload = (id: string, version = 1, data = pdf) =>
    api
      .post(prefix + 'files/projects/' + id)
      .set('Authorization', auth)
      .query({ expected_version: version })
      .attach('file', data, 'document.pdf');
  const get = (url: string) => api.get(url).set('Authorization', auth);

  it('refuses a bucket granting public read access', async () => {
    isPublic = true;
    await expect(storage.onModuleInit()).rejects.toThrow('must be private');
  });

  it('streams through Nest only while referenced and retains unlinked objects in the paginated inventory', async () => {
    const id = await project();
    const first = (await upload(id).expect(201)).body;
    const key = 'projects/' + first.file_name;
    expect(first).toMatchObject({ version: 2, url: prefix + 'files/' + key });
    expect(objects.get(key)).toEqual(pdf);
    const start = reads;
    await api.get(first.url).expect(401);
    expect(reads).toBe(start);
    const download = await get(first.url)
      .expect(200)
      .expect('Cache-Control', 'private, no-store')
      .expect('Content-Type', 'application/pdf');
    expect(download.body).toEqual(pdf);
    const second = (await upload(id, 2).expect(201)).body;
    expect(second.version).toBe(3);
    await get(first.url).expect(404);
    expect(reads).toBe(start + 1);
    expect(objects.has(key)).toBe(true);
    const files = await inventory(db, storage);
    expect(files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ file: first.file_name, referenced: false }),
        expect.objectContaining({
          file: second.file_name,
          referenced: true,
          record_id: id,
        }),
      ]),
    );
    objects.delete('projects/' + second.file_name);
    await get(second.url).expect(404);
  });

  it('rejects invalid signatures, oversized bodies and old versions before sending data to S3', async () => {
    const id = await project();
    const initialSize = objects.size;
    await upload(id, 1, Buffer.from('invalid')).expect(400);
    await upload(id, 1, Buffer.alloc(10 * 1024 * 1024 + 1)).expect(413);
    await upload(id, 2).expect(409);
    expect(objects.size).toBe(initialSize);
  });

  it('keeps the previous link and version if B2 rejects a replacement', async () => {
    const id = await project();
    const first = (await upload(id).expect(201)).body;
    failPut = true;
    const failure = await upload(id, 2).expect(503);
    expect(failure.text).not.toContain('private diagnostic');
    const { body } = await get(prefix + 'projects/' + id).expect(200);
    expect(body).toMatchObject({ pdf_path: first.url, version: 2 });
  });

  it('rejects a version lost during upload and keeps the object private and unlinked', async () => {
    const id = await project();
    const initialSize = objects.size;
    beforePut = () =>
      db.query('UPDATE projects SET version = version + 1 WHERE id = $1', [id]);
    await upload(id).expect(409);
    expect(objects.size).toBe(initialSize + 1);
    const key = [...objects.keys()].at(-1)!;
    await get(prefix + 'files/' + key).expect(404);
    const { body } = await get(prefix + 'projects/' + id).expect(200);
    expect(body).toMatchObject({ pdf_path: null, version: 2 });
  });
});

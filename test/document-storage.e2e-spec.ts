import { getChileTodayString } from '../src/common/utils/date.util';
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
  let failHead = false;
  let isPublic = false;
  let beforePut: (() => Promise<void>) | undefined;
  const objects = new Map<string, Buffer>();
  const pdf = Buffer.from('%PDF-1.7 test\n%%EOF');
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
    } else if (req.method === 'HEAD') {
      const file = objects.get(key);
      if (failHead) res.writeHead(503).end();
      else if (!file) res.writeHead(404).end();
      else res.writeHead(200, { 'Content-Length': file.length }).end();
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
    failHead = false;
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
        details: [
          {
            item_number: 1,
            description: 'Work',
            quantity: 1,
            unit_price: 100,
            total: 100,
          },
        ],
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

  it('distinguishes unlinked, unavailable and missing objects during recovery', async () => {
    const id = await project();
    const {
      body: { commercial_sheet: folio },
    } = await get(prefix + 'projects/' + id).expect(200);
    const inspect = async () =>
      (
        await api
          .post(prefix + 'projects/review')
          .set('Authorization', auth)
          .send({ folio })
          .expect(200)
      ).body;
    failPut = true;
    await upload(id).expect(503);
    expect((await inspect()).documents[0].state).toBe('NOT_ATTACHED');
    failPut = false;
    const saved = await upload(id).expect(201);
    failHead = true;
    const offline = await inspect();
    expect(offline).toMatchObject({
      state: 'STORAGE_UNAVAILABLE',
      action: 'RETRY_READ',
      documents: [{ state: 'UNAVAILABLE' }],
    });
    expect(JSON.stringify(offline)).not.toContain(saved.body.file_name);
    failHead = false;
    objects.delete('projects/' + saved.body.file_name);
    expect((await inspect()).documents[0].state).toBe('MISSING');
    await upload(id, 2).expect(201);
    expect((await inspect()).state).toBe('COMPLETE');
  });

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
    const count = objects.size;
    expect((await upload(id, 2).expect(201)).body).toEqual(first);
    expect(objects.size).toBe(count);
    const second = (
      await upload(id, 2, Buffer.from('%PDF-1.7 different\n%%EOF')).expect(201)
    ).body;
    expect(second.version).toBe(3);
    await get(first.url).expect(404);
    expect(reads).toBe(start + 3);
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
    await upload(id, 1, Buffer.from('%PDF-1.7 truncated')).expect(400);
    await upload(id, 1, Buffer.alloc(10 * 1024 * 1024 + 1)).expect(413);
    await upload(id, 2).expect(409);
    expect(objects.size).toBe(initialSize);
  });

  it('keeps the previous link and version if B2 rejects a replacement', async () => {
    const id = await project();
    const first = (await upload(id).expect(201)).body;
    failPut = true;
    const failure = await upload(
      id,
      2,
      Buffer.from('%PDF-1.7 new\n%%EOF'),
    ).expect(503);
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

  it('requires monetary items and exact totals, preserves order and separates contacts', async () => {
    const create = (details: object[], total_cost = 100) =>
      api
        .post(prefix + 'projects')
        .set('Authorization', auth)
        .send({
          client_id: clientId,
          sheet: sheet++,
          date: '2026-01-01',
          title: 'Workflow',
          total_cost,
          total_net: 100,
          assignee: 'Example',
          assignee_email: 'sample@example.org',
          prepared_by: 'Author',
          details,
        });
    const header = {
      item_number: '1',
      description: 'Title',
      heading: true,
      quantity: 0,
      unit_price: 0,
      total: 0,
    };
    const line = {
      item_number: '1.10',
      description: 'Work',
      quantity: 1,
      unit_price: 100,
      total: 100,
    };
    await create([]).expect(400);
    await create([header]).expect(400);
    await create([line], 90).expect(400);
    const { body } = await create([header, line]).expect(201);
    expect(
      (await get(prefix + 'projects/' + body.id).expect(200)).body.details.map(
        (x: { item_number: string }) => x.item_number,
      ),
    ).toEqual(['1', '1.10']);
    expect(
      (await get(prefix + 'projects/contacts/' + clientId).expect(200)).body,
    ).toContainEqual({
      assignee: 'Example',
      assignee_email: 'sample@example.org',
    });
  });

  it('links two orders and two installments, warns before closure, and protects a paid project', async () => {
    const id = await project();
    const patch = (path: string, fields: object) =>
      api
        .patch(prefix + path)
        .set('Authorization', auth)
        .send(fields);
    const close = () =>
      patch('projects/' + id, {
        status: 'PAID',
        work_completed_confirmation: true,
        expected_version: 2,
      });
    const alerts = async () =>
      (await get(prefix + 'reports/notifications').expect(200)).body.filter(
        (a: { id: string }) => a.id === id,
      );
    await patch('projects/' + id, {
      status: 'COMPLETED',
      payment_modality: 'INSTALLMENTS',
      expected_version: 1,
    }).expect(200);
    expect(await alerts()).toMatchObject([{ kind: 'unbilled' }]);
    const order = (num: string) =>
      api
        .post(prefix + 'files/orders/' + id)
        .set('Authorization', auth)
        .field('date', '2026-01-01')
        .field('number', num)
        .attach('file', pdf, 'order.pdf');
    const first = (await order('A').expect(201)).body;
    await order('B').expect(201);
    await order('A').expect(409);
    await api.get(first.pdf_path).expect(401);
    await get(first.pdf_path).expect(200);
    await close().expect(400);
    const issue = (n: number, days: number, net: number, iva: number) =>
      api
        .post(prefix + 'invoices')
        .set('Authorization', auth)
        .send({
          project_id: id,
          issue_date: '2020-01-01',
          due_date: new Date(
            Date.parse(getChileTodayString()) + days * 86400000,
          )
            .toISOString()
            .slice(0, 10),
          installment_number: n,
          sii_number: 100 + n,
          purchase_order_number: n === 1 ? 'A' : 'B',
          net_amount: net,
          iva_amount: iva,
          total_amount: net + iva,
        });
    const a = (await issue(1, 0, 60, 11).expect(201)).body;
    const b = (await issue(2, 8, 40, 8).expect(201)).body;
    expect(await alerts()).toMatchObject([{ kind: 'today' }]);
    const due = new Date(Date.parse(getChileTodayString()) + 7 * 86400000)
      .toISOString()
      .slice(0, 10);
    await patch('invoices/' + b.id, {
      expected_version: 1,
      due_date: due,
    }).expect(200);
    expect(await alerts()).toMatchObject([{ kind: 'today' }, { kind: 'soon' }]);
    const pay = (key: string) =>
      patch('invoices/' + key, {
        status: 'PAID',
        expected_version: key === b.id ? 2 : 1,
      }).expect(200);
    await pay(a.id);
    await close().expect(400);
    await pay(b.id);
    await close().expect(400);
    expect(await alerts()).toMatchObject([{ kind: 'settled' }]);
    for (const key of [a.id, b.id])
      await api
        .post(prefix + 'files/invoices/' + key)
        .set('Authorization', auth)
        .query({ expected_version: key === b.id ? 3 : 2 })
        .attach('file', pdf, 'invoice.pdf')
        .expect(201);
    const invoice = (await get(prefix + 'invoices/' + b.id).expect(200)).body;
    const key = invoice.pdf_path.slice((prefix + 'files/').length);
    expect(objects.delete(key)).toBe(true);
    await get(invoice.pdf_path).expect(404);
    await close().expect(400);
    expect(await alerts()).toMatchObject([{ kind: 'settled' }]);
    objects.set(key, pdf);
    failHead = true;
    await close().expect(503);
    failHead = false;
    expect(
      (await get(prefix + 'projects/' + id).expect(200)).body,
    ).toMatchObject({
      status: 'COMPLETED',
      version: 2,
    });
    expect(await alerts()).toMatchObject([{ kind: 'settled' }]);
    const paid = (await close().expect(200)).body;
    expect(paid.orders).toHaveLength(2);
    expect(paid.progress).toMatchObject({
      paid: 119,
      can_close: true,
      pending_payment: 0,
    });
    expect(await alerts()).toHaveLength(0);
    await patch('invoices/' + a.id, {
      status: 'PENDING',
      expected_version: 3,
    }).expect(400);
    await patch('projects/' + id, {
      status: 'COMPLETED',
      expected_version: 3,
    }).expect(200);
    await patch('invoices/' + a.id, {
      status: 'PENDING',
      expected_version: 3,
      due_date: '2021-01-01',
    }).expect(200);
    expect(await alerts()).toMatchObject([{ kind: 'overdue' }]);
  }, 20000);
  it('uses two order PDFs and three invoices for one payment without multiplying the budget', async () => {
    const post = (path: string) =>
      api.post(prefix + path).set('Authorization', auth);
    const patch = (path: string, data: object) =>
      api
        .patch(prefix + path)
        .set('Authorization', auth)
        .send(data);
    const net = 840336;
    const { body: p } = await post('projects')
      .send({
        client_id: clientId,
        sheet: sheet++,
        title: 'Single payment',
        requires_order: true,
        date: '2026-11-01',
        total_net: net,
        details: [
          {
            item_number: 1,
            description: 'Work',
            quantity: 1,
            unit_price: net,
            total: net,
          },
        ],
      })
      .expect(201);
    const path = 'projects/' + p.id;
    await patch(path, { expected_version: 1, status: 'COMPLETED' }).expect(200);
    const close = {
      expected_version: 2,
      status: 'PAID',
      work_completed_confirmation: true,
    };
    const base = {
      project_id: p.id,
      issue_date: '2026-11-01',
      sii_number: 8300,
      net_amount: 504202,
      iva_amount: 95798,
      total_amount: 600000,
    };
    await post('invoices').send(base).expect(400);
    await post('invoices')
      .send({ ...base, sii_number: null })
      .expect(400);
    for (const number of ['ONE', 'TWO'])
      await post('files/orders/' + p.id)
        .field('number', number)
        .field('date', '2026-11-01')
        .attach('file', pdf, 'order.pdf')
        .expect(201);
    const other = await project();
    await post('invoices')
      .send({ ...base, project_id: other, purchase_order_number: 'ONE' })
      .expect(400);
    const input = { ...base, purchase_order_number: 'ONE', status: 'PAID' };
    const issue = (data: object) => post('invoices').send(data).expect(201);
    const small = {
      ...input,
      net_amount: 168067,
      iva_amount: 31933,
      total_amount: 200000,
    };
    const [a, b, c] = await Promise.all([
      issue(input),
      issue({ ...small, sii_number: 8301 }),
      issue({
        ...small,
        purchase_order_number: 'TWO',
        sii_number: 8302,
        status: 'PENDING',
      }),
    ]);
    const read = async () => (await get(prefix + path).expect(200)).body;
    expect((await read()).progress).toMatchObject({
      gross: 1000000,
      invoiced: 1000000,
      paid: 800000,
      pending_invoice: 0,
      pending_payment: 200000,
      can_close: false,
    });
    const billing = (await get(prefix + 'reports/projects/' + p.id)).body
      .billing;
    expect(billing).toMatchObject({
      invoiced_total: 1000000,
      paid_total: 800000,
      pending_collection: 200000,
    });
    expect(
      (await get(prefix + 'projects?order=DESC&search=' + p.sheet)).body.data[0]
        .billing,
    ).toMatchObject({ gross: 1000000, invoiced: 1000000, paid: 800000 });
    await patch(path, close).expect(400);
    for (const item of [a, b, c])
      await post('files/invoices/' + item.body.id)
        .query({ expected_version: 1 })
        .attach('file', pdf, 'invoice.pdf')
        .expect(201);
    await patch(path, close).expect(400);
    const stale = (await read()).billing_revision;
    await patch('invoices/' + c.body.id, {
      expected_version: 2,
      status: 'PAID',
    }).expect(200);
    await patch(path, { ...close, billing_revision: stale }).expect(409);
    const current = await read();
    expect(current.progress.can_close).toBe(true);
    await patch(path, {
      ...close,
      billing_revision: current.billing_revision,
    }).expect(200);
    expect(await read()).toMatchObject({
      status: 'PAID',
      active_closure_adjustment: null,
      progress: { pending_payment: 0, paid: 1000000 },
    });
    expect(
      await db.query('SELECT status,version FROM projects WHERE id=$1', [p.id]),
    ).toEqual([{ status: 'PAID', version: 3 }]);
  }, 15000);
});

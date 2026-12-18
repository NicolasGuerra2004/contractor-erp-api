import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { User } from '../src/auth/entities/user.entity';
import { configureApi } from '../src/config/api.config';
import source from '../src/config/typeorm.config';

describe('Contractor ERP API (e2e)', () => {
  const database = 'erp_test_' + randomUUID().replaceAll('-', '');
  const email = 'admin@example.com';
  const password = randomUUID();
  const prefix = '/api/v1';
  const uuid = randomUUID();
  if (source.options.type !== 'postgres')
    throw new Error('PostgreSQL required');
  const server = new DataSource({
    ...source.options,
    database: 'postgres',
    entities: [],
    migrations: [],
    installExtensions: false,
  });
  let created = false;
  const db = new DataSource({ ...source.options, database });
  let app: INestApplication<App>;
  let api: ReturnType<typeof request>;
  let auth: string;

  beforeAll(async () => {
    await server.initialize();
    await server.query(`CREATE DATABASE "${database}"`);
    created = true;

    await db.initialize();
    await db.runMigrations();

    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(getDataSourceToken())
      .useValue(db)
      .compile();

    app = moduleFixture.createNestApplication();
    const config = app.get(ConfigService);
    config.set('ADMIN_EMAIL', email);
    config.set('ADMIN_PASSWORD', password);
    configureApi(app);
    await app.init();
    const user = await db.getRepository(User).findOneByOrFail({ email });
    expect(user.roles).toEqual(['admin']);
    auth =
      'Bearer ' +
      app
        .get(JwtService)
        .sign({ id: user.id, session_version: user.session_version });
    api = request(app.getHttpServer());
  }, 30000);

  afterAll(async () => {
    try {
      await app?.close();
      if (db.isInitialized) await db.destroy();
      if (created) await server.query(`DROP DATABASE "${database}"`);
    } finally {
      if (server.isInitialized) await server.destroy();
    }
  }, 15000);

  it.each([
    'clients',
    'projects',
    'materials',
    'invoices',
    'debts',
    'reports/dashboard',
    'auth/check-status',
  ])('requires a token for GET /%s', async (path) => {
    await api.get(`${prefix}/${path}`).expect(401);
  });

  it('protects password changes and validates both fields', async () => {
    const path = prefix + '/auth/change-password';
    await api.patch(path).send({}).expect(401);
    await api
      .patch(path)
      .set('Authorization', auth)
      .send({ currentPassword: 'short', newPassword: 'short' })
      .expect(400);
  });

  it('assigns user privileges, verifies a password change and throttles the sixth login', async () => {
    const path = prefix + '/auth';
    const credentials = { email: 'user@example.com', password: 'UserPass123' };
    const { body } = await api
      .post(path + '/register')
      .set('Authorization', auth)
      .send({ ...credentials, full_name: 'Test User' })
      .expect(201);
    expect(body.roles).toEqual(['user']);
    expect(body).not.toHaveProperty('password');
    const userAuth = 'Bearer ' + body.token;
    await api
      .post(path + '/register')
      .set('Authorization', userAuth)
      .send({})
      .expect(403);
    const newPassword = 'NewUserPass123';
    await api
      .patch(path + '/change-password')
      .set('Authorization', userAuth)
      .send({ currentPassword: 'wrong-password', newPassword })
      .expect(401);
    await api
      .patch(path + '/change-password')
      .set('Authorization', userAuth)
      .send({ currentPassword: credentials.password, newPassword })
      .expect(200);
    await api
      .post(path + '/login')
      .send(credentials)
      .expect(401);
    await api
      .post(path + '/login')
      .send({ ...credentials, password: newPassword })
      .expect(201);
    for (let attempt = 3; attempt <= 5; attempt++) {
      await api
        .post(path + '/login')
        .send({ email: 'invalid' })
        .expect(400);
    }
    await api
      .post(path + '/login')
      .send(credentials)
      .expect(429);
  });

  it.each([
    'clients?search=Ana&limit=5&offset=0',
    'projects?search=003&status=PENDING',
    `materials?projectId=${uuid}&search=parts`,
    `invoices?projectId=${uuid}&status=PENDING`,
    'debts?period=2025-02&isPaid=false&serviceType=LUZ',
  ])('accepts valid query filters on %s', async (path) => {
    const { body } = await api
      .get(`${prefix}/${path}`)
      .set('Authorization', auth)
      .expect(200);
    expect(body).toHaveProperty('meta.total');
  });

  it.each([
    'clients?unknown=value',
    'projects?limit=101',
    'materials?projectId=bad',
    'invoices?status=UNKNOWN',
    'debts?isPaid=anything',
    'debts?period=2025-13',
    'reports/dashboard',
    'reports/dashboard?period=2025-00',
    'reports/dashboard?period=0000-01',
  ])('rejects invalid queries on %s', async (path) => {
    await api.get(`${prefix}/${path}`).set('Authorization', auth).expect(400);
  });

  it.each([
    ['clients', { name: null }],
    ['clients', { rut: null }],
    ['projects', { total_net: null }],
    ['projects', { status: null }],
    ['projects', { payment_modality: null }],
    ['projects', { details: null }],
    ['materials', { total_amount: null }],
    ['materials', { document_type: null }],
    ['invoices', { net_amount: null }],
    ['invoices', { status: null }],
    ['invoices', { due_date: null }],
    ['debts', { amount: null }],
    ['debts', { is_paid: null }],
    ['projects', { pdf_path: '/file' }],
    ['invoices', { pdf_path: '/file' }],
    ['materials', { receipt_path: '/file' }],
    ['debts', { receipt_path: '/file' }],
  ] as const)(
    'rejects invalid PATCH /%s %j before persistence',
    async (path, fields) => {
      await api
        .patch(`${prefix}/${path}/${uuid}`)
        .set('Authorization', auth)
        .send(
          ['projects', 'invoices', 'materials'].includes(path)
            ? { ...fields, expected_version: 1 }
            : fields,
        )
        .expect(400);
    },
  );

  it('clears nullable debt fields and filters false independently of true', async () => {
    const path = prefix + '/debts';
    const debt = {
      service_type: 'LUZ',
      period: '2025-02',
      amount: 500,
      due_date: '2025-02-01',
      account_number: '123',
      provider: 'Grid',
    };
    const { body } = await api
      .post(path)
      .set('Authorization', auth)
      .send(debt)
      .expect(201);
    await api
      .patch(path + '/' + body.id)
      .set('Authorization', auth)
      .send({ account_number: null, provider: '' })
      .expect(200);
    const { body: unpaid } = await api
      .get(path + '?isPaid=false')
      .set('Authorization', auth)
      .expect(200);
    expect(unpaid.data).toEqual([
      expect.objectContaining({
        provider: null,
        account_number: null,
        due_date: debt.due_date,
      }),
    ]);
    const { body: paid } = await api
      .get(path + '?isPaid=true')
      .set('Authorization', auth)
      .expect(200);
    expect(paid.meta.total).toBe(0);
  });

  it.each([`invalid/${uuid}`, 'projects/invalid'])(
    'rejects invalid upload destinations %s before storage',
    async (path) => {
      await api
        .post(prefix + '/files/' + path)
        .set('Authorization', auth)
        .attach('file', Buffer.from('%PDF-1.7\n%%EOF'), 'test.pdf')
        .expect(400);
    },
  );

  it('persists fractional details, protects active invoices, and counts payments in their own month', async () => {
    const post = (path: string) =>
      api.post(prefix + '/' + path).set('Authorization', auth);
    const { body: client } = await post('clients')
      .send({ rut: '12.345.678-5', name: 'Customer' })
      .expect(201);
    const { body: project } = await post('projects')
      .send({
        client_id: client.id,
        sheet: 100,
        title: 'Job',
        total_net: 100,
        date: '2025-02-01',
        details: [
          {
            item_number: 1,
            description: 'Line',
            quantity: 1.25,
            unit_price: 80,
            total: 100,
          },
        ],
      })
      .expect(201);
    const { body: invoice } = await post('invoices')
      .send({
        project_id: project.id,
        status: 'PAID',
        sii_number: 1001,
        paid_at: '2025-03-01',
        issue_date: '2025-02-28',
        net_amount: 100,
        iva_amount: 19,
        total_amount: 119,
      })
      .expect(201);
    const { body: saved } = await api
      .get(prefix + '/projects/100')
      .set('Authorization', auth)
      .expect(200);
    expect(saved.details[0].quantity).toBe(1.25);
    await api
      .patch(prefix + '/projects/' + project.id)
      .set('Authorization', auth)
      .send({
        expected_version: project.version,
        payment_modality: 'INSTALLMENTS',
      })
      .expect(400);
    const purchase = {
      supplier_rut: '12.345.678-5',
      document_number: ' ABC ',
      purchase_date: '2025-02-01',
      net_amount: 50,
      iva_amount: 10,
      total_amount: 60,
      allocations: [
        { project_id: project.id, net_amount: 50, description: 'Materials' },
      ],
    };
    await post('materials').send(purchase).expect(201);
    await post('materials')
      .send({ ...purchase, supplier_rut: '12345678-5', document_number: 'ABC' })
      .expect(409);
    const dashboard = (period: string) =>
      api
        .get(prefix + '/reports/dashboard?period=' + period)
        .set('Authorization', auth)
        .expect(200);
    const feb = await dashboard('2025-02');
    expect(feb.body).toMatchObject({
      projects: { PENDING: 1, COMPLETED: 0, CANCELLED: 0 },
      billing: {
        issued_net: 100,
        issued_total: 119,
        paid_net: 0,
        paid_total: 0,
      },
      purchases: { net_amount: 50, total_amount: 60 },
      tax_balance: { estimated_iva_to_pay: 9 },
    });
    const march = await dashboard('2025-03');
    expect(march.body.billing).toEqual({
      issued_net: 0,
      issued_total: 0,
      paid_net: 100,
      paid_total: 119,
    });
    const { body: updated } = await api
      .patch(prefix + '/invoices/' + invoice.id)
      .set('Authorization', auth)
      .send({ expected_version: invoice.version, status: 'PENDING' })
      .expect(200);
    expect(updated.paid_at).toBeNull();
    expect(updated.issue_date).toBe('2025-02-28');
    const overdue = await api
      .get(prefix + '/invoices/overdue')
      .set('Authorization', auth)
      .expect(200);
    expect(overdue.body).toEqual([
      expect.objectContaining({ id: invoice.id, due_date: '2025-03-30' }),
    ]);
    const collections = await api
      .get(prefix + '/reports/collections')
      .set('Authorization', auth)
      .expect(200);
    expect(collections.body.summary).toMatchObject({
      overdue_count: 1,
      total_overdue: 119,
      total_overdue_net: 100,
      total_overdue_iva: 19,
    });
    expect((await dashboard('2025-03')).body.billing.paid_net).toBe(0);
    const { body: attachment } = await post('files/invoices/' + invoice.id)
      .query({ expected_version: updated.version })
      .attach('file', Buffer.from('%PDF-1.7\n%%EOF'), {
        filename: 'invoice.txt',
        contentType: 'application/pdf',
      })
      .expect(201);
    expect(attachment.file_name).toMatch(/^[a-f0-9-]{36}\.pdf$/);
    try {
      const { body } = await api
        .get(prefix + '/invoices/' + invoice.id)
        .set('Authorization', auth)
        .expect(200);
      expect(body.pdf_path).toBe(attachment.url);
      await api
        .get(attachment.url)
        .set('Authorization', auth)
        .expect('Content-Type', /application\/pdf/)
        .expect(200);
    } finally {
      await unlink(
        join(
          process.cwd(),
          'static',
          'uploads',
          'invoices',
          attachment.file_name,
        ),
      );
    }
  });
});

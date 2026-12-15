import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readFile,
  rmdir,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { getChileTodayString } from '../src/common/utils/date.util';
import { configureApi } from '../src/config/api.config';
import source from '../src/config/typeorm.config';
import { inventory } from '../src/files/inventory';

describe('Final business rules (e2e)', () => {
  if (source.options.type !== 'postgres')
    throw new Error('PostgreSQL required');
  const database = 'erp_final_' + randomUUID().replaceAll('-', '');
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
  const prefix = '/api/v1/';
  const get = (path: string) =>
    api.get(prefix + path).set('Authorization', auth);
  const post = (path: string, data: object) =>
    api
      .post(prefix + path)
      .set('Authorization', auth)
      .send(data);
  const patch = (path: string, data: object) =>
    api
      .patch(prefix + path)
      .set('Authorization', auth)
      .send(data);
  const create = async (path: string, data: object) =>
    (await post(path, data).expect(201)).body;
  const dashboard = async (period: string) =>
    (await get('reports/dashboard?period=' + period).expect(200)).body;
  const debt = {
    service_type: 'LUZ',
    period: '2025-02',
    provider: 'Red Norte',
    account_number: '000A-12',
    amount: 1200,
    due_date: '2025-02-28',
  };
  const amounts = { net_amount: 100, iva_amount: 19, total_amount: 119 };
  let clientId: string;
  let sheet = 10;
  const projectData = () => ({
    client_id: clientId,
    sheet: sheet++,
    title: 'Obra',
    date: '2024-02-29',
    total_net: 100,
  });
  const project = async () =>
    (await create('projects', projectData())).id as string;
  const purchaseData = (project_id: string) => ({
    document_number: 'A1',
    purchase_date: '2024-02-28',
    ...amounts,
    allocations: [{ project_id, description: 'Pintura', net_amount: 100 }],
  });

  beforeAll(async () => {
    await server.initialize();
    await server.query(`CREATE DATABASE "${database}"`);
    created = true;
    await db.initialize();
    await db.runMigrations();
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(getDataSourceToken())
      .useValue(db)
      .compile();
    app = module.createNestApplication();
    const email = 'final@example.com';
    const password = randomUUID().slice(0, 6);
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
    clientId = (
      await create('clients', { name: 'PRUEBA 100%_A', rut: '12.345.678-5' })
    ).id;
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

  // Allow both application checks to finish before either SQL write can proceed.
  async function simultaneous(
    a: request.Test,
    b: request.Test,
    success: number,
  ) {
    const gate = db.createQueryRunner();
    await gate.startTransaction();
    let results;
    let waiting = 0;
    try {
      await gate.query('LOCK TABLE debts IN SHARE MODE');
      results = Promise.all([a, b]);
      for (let n = 0; n < 200 && waiting < 2; n++) {
        const [row] =
          await db.query(`SELECT count(*)::int n FROM pg_stat_activity
          WHERE datname=current_database() AND wait_event_type='Lock'
          AND (query LIKE 'INSERT INTO "debts"%' OR query LIKE 'UPDATE "debts"%')`);
        waiting = row.n;
        if (waiting < 2) await delay(10);
      }
    } finally {
      await gate.rollbackTransaction();
      await gate.release();
    }
    const responses = await results;
    expect(waiting).toBe(2);
    expect(responses.map((r) => r.status).sort((a, b) => a - b)).toEqual([
      success,
      409,
    ]);
    const conflict = responses.find((r) => r.status === 409);
    expect(conflict?.body.message).toContain('provider');
    expect(JSON.stringify(conflict?.body)).not.toMatch(/23505|uq_debt|Key \(/);
  }

  it('lets exactly one of two identical bills through and counts it once', async () => {
    await simultaneous(post('debts', debt), post('debts', debt), 201);
    expect((await dashboard(debt.period)).debts).toEqual({
      pending_count: 1,
      pending_amount: 1200,
      paid_count: 0,
      paid_amount: 0,
    });
  }, 10000);

  it('uses normalized provider, period, service and the literal account on create and patch', async () => {
    const input = { ...debt, period: '2025-03' };
    const first = await create('debts', {
      ...input,
      provider: '  Red  del\tSUR ',
      account_number: '  000A-12 ',
    });
    expect(first).toMatchObject({
      provider: 'Red del SUR',
      account_number: '000A-12',
    });
    await post('debts', { ...input, provider: 'red DEL sur' }).expect(409);
    const other = await create('debts', { ...input, provider: 'Red Oriente' });
    await patch('debts/' + other.id, { provider: '  RED   DEL SUR ' }).expect(
      409,
    );
    expect((await get('debts/' + other.id)).body.provider).toBe('Red Oriente');
    await patch('debts/' + other.id, { provider: 'Red Nueva' }).expect(200);
    await patch('debts/' + first.id, { provider: 'RED DEL SUR' }).expect(200);
    for (const account_number of ['A-12', '000a-12', '000A12']) {
      await create('debts', {
        ...input,
        provider: 'red del sur',
        account_number,
      });
    }
    await create('debts', {
      ...input,
      provider: 'RED DEL SUR',
      service_type: 'AGUA',
    });
    await create('debts', {
      ...input,
      provider: 'RED DEL SUR',
      period: '2025-04',
    });
  });

  it('protects against concurrent edits to the same normalized key', async () => {
    const input = { ...debt, period: '2025-05' };
    const a = await create('debts', { ...input, provider: 'Luz A' });
    const b = await create('debts', { ...input, provider: 'Luz B' });
    await simultaneous(
      patch('debts/' + a.id, { provider: 'Común' }),
      patch('debts/' + b.id, { provider: ' COMÚN ' }),
      200,
    );
    expect((await get('debts?period=2025-05')).body.meta.total).toBe(2);
  }, 10000);

  it('treats missing and blank keys as equal, while OTRO remains repeatable', async () => {
    const input = { ...debt, period: '2025-06', account_number: null };
    await create('debts', input);
    await post('debts', { ...input, account_number: '  ' }).expect(409);
    await create('debts', { ...input, provider: null });
    await post('debts', {
      ...input,
      provider: ' ',
      account_number: undefined,
    }).expect(409);
    await expect(
      db.query(`INSERT INTO debts(service_type,period,provider,account_number,due_date,amount)
        VALUES ('LUZ','2025-06','  ',NULL,'2025-06-01',2)`),
    ).rejects.toMatchObject({ driverError: { code: '23505' } });
    const other = { ...input, service_type: 'OTRO' };
    const result = await create('debts', other);
    await create('debts', other);
    await patch('debts/' + result.id, { service_type: 'LUZ' }).expect(409);
    await patch('debts/' + result.id, { amount: 2 }).expect(200);
  });

  it('resolves, corrects, reverses and re-registers payments and reports by obligation period', async () => {
    const period = '2025-07';
    const pending = await create('debts', {
      ...debt,
      period,
      is_paid: false,
      paid_at: '2025-01-01',
    });
    expect(pending.paid_at).toBeNull();
    const paid = await create('debts', {
      ...debt,
      period,
      account_number: null,
      is_paid: true,
      paid_at: '2025-08-10',
      amount: 800,
    });
    expect(paid.paid_at).toBe('2025-08-10');
    expect((await dashboard(period)).debts).toEqual({
      paid_count: 1,
      paid_amount: 800,
      pending_count: 1,
      pending_amount: 1200,
    });
    const path = 'debts/' + pending.id;
    const edit = async (fields: object) =>
      (await patch(path, fields).expect(200)).body;
    expect(await edit({ is_paid: true, paid_at: '2025-08-01' })).toMatchObject({
      is_paid: true,
      paid_at: '2025-08-01',
    });
    expect((await edit({ description: 'Edited' })).paid_at).toBe('2025-08-01');
    expect((await edit({ paid_at: '2025-08-02' })).paid_at).toBe('2025-08-02');
    expect(await edit({ is_paid: false })).toMatchObject({
      is_paid: false,
      paid_at: null,
    });
    expect((await edit({ paid_at: '2025-08-10' })).paid_at).toBeNull();
    expect((await edit({ is_paid: true })).paid_at).toBe(getChileTodayString());
    expect((await dashboard(period)).debts).toEqual({
      paid_count: 2,
      paid_amount: 2000,
      pending_count: 0,
      pending_amount: 0,
    });
    expect(
      (await create('debts', { ...debt, period: '2025-08', is_paid: true }))
        .paid_at,
    ).toBe(getChileTodayString());
    for (const fields of ['is_paid=false', 'paid_at=NULL']) {
      await expect(
        db.query(`UPDATE debts SET ${fields} WHERE id=$1`, [paid.id]),
      ).rejects.toMatchObject({
        driverError: { code: '23514', constraint: 'chk_debt_payment' },
      });
    }
  });

  it('excludes drafts everywhere, then uses actual business dates when issued, paid and corrected', async () => {
    const project_id = await project();
    const data = {
      project_id,
      issue_date: '2023-02-01',
      due_date: '2023-02-28',
      ...amounts,
    };
    const cancel = {
      status: 'CANCELLED',
      credit_note_number: 23,
      credit_note_date: '2023-03-12',
    };
    const invalid = [{ status: 'PAID' }, cancel, { paid_at: '2023-02-10' }];
    for (const fields of invalid)
      await post('invoices', { ...data, ...fields }).expect(400);
    const draft = await create('invoices', data);
    const path = 'invoices/' + draft.id;
    expect(draft).toMatchObject({
      version: 1,
      is_draft: true,
      status: 'PENDING',
    });
    await post('invoices', data).expect(409);
    for (const fields of invalid)
      await patch(path, { ...fields, expected_version: 1 }).expect(400);
    await expect(
      db.query("UPDATE invoices SET status='PAID' WHERE id=$1", [draft.id]),
    ).rejects.toMatchObject({
      driverError: { constraint: 'chk_invoice_draft' },
    });
    const projectReport = async () =>
      (await get('reports/projects/' + project_id)).body.billing;
    const clientReport = async () =>
      (await get('reports/clients/' + clientId)).body.summary;
    const tax = async () =>
      (await get('reports/tax?period=2023-02')).body.sales;
    expect(
      (await get('projects/' + project_id)).body.invoices[0].is_draft,
    ).toBe(true);
    expect(
      (await get('invoices?projectId=' + project_id)).body.data[0].is_draft,
    ).toBe(true);
    expect(await projectReport()).toMatchObject({
      invoiced_net: 0,
      pending_to_invoice_net: 100,
      pending_collection: 0,
    });
    expect(await clientReport()).toMatchObject({
      total_invoiced: 0,
      total_paid: 0,
      total_pending_debt: 0,
    });
    expect(await dashboard('2023-02')).toMatchObject({
      billing: { issued_total: 0, paid_total: 0 },
      collections: { pending_count: 0, overdue_count: 0 },
    });
    expect(await tax()).toMatchObject({ invoices_count: 0, iva_debit: 0 });
    expect((await get('reports/collections')).body.items).toHaveLength(0);
    expect((await get('invoices/overdue')).body).toHaveLength(0);

    const edited = await patch(path, {
      expected_version: 1,
      purchase_order_number: 'OC',
    }).expect(200);
    expect(edited.body.is_draft).toBe(true);
    const issued = await patch(path, {
      expected_version: 2,
      sii_number: 420,
    }).expect(200);
    expect(issued.body).toMatchObject({
      version: 3,
      is_draft: false,
      issue_date: data.issue_date,
      due_date: data.due_date,
    });
    await patch(path, { expected_version: 3, sii_number: null }).expect(400);
    expect(await projectReport()).toMatchObject({
      invoiced_net: 100,
      pending_to_invoice_net: 0,
      pending_collection: 119,
    });
    expect(await clientReport()).toMatchObject({
      total_invoiced: 119,
      total_pending_debt: 119,
    });
    expect(await dashboard('2023-02')).toMatchObject({
      billing: { issued_total: 119 },
      collections: { overdue_count: 1 },
    });
    expect(await tax()).toMatchObject({ invoices_count: 1, iva_debit: 19 });
    expect((await get('reports/collections')).body.items[0].invoice_id).toBe(
      draft.id,
    );
    expect((await get('invoices/overdue')).body[0]).toMatchObject({
      id: draft.id,
      is_draft: false,
    });
    await patch(path, {
      expected_version: 3,
      status: 'PAID',
      paid_at: '2023-03-01',
    }).expect(200);
    expect((await dashboard('2023-02')).billing.paid_total).toBe(0);
    expect((await dashboard('2023-03')).billing.paid_total).toBe(119);
    await patch(path, {
      expected_version: 4,
      net_amount: 200,
      iva_amount: 38,
      total_amount: 238,
    }).expect(200);
    expect((await tax()).iva_debit).toBe(38);
    expect((await dashboard('2023-03')).billing.paid_total).toBe(238);
    await patch(path, { expected_version: 4, ...cancel }).expect(409);
    const cancelled = await patch(path, {
      expected_version: 5,
      ...cancel,
    }).expect(200);
    expect(cancelled.body.paid_at).toBe('2023-03-01');
    expect((await get('reports/tax?period=2023-03')).body.sales.iva_debit).toBe(
      -38,
    );
    await post('invoices', { ...data, sii_number: 420 }).expect(409);
  });

  it('requires a valid supplier RUT for the final type and counts shared VAT once', async () => {
    const first = await project();
    const second = await project();
    const input = purchaseData(first);
    const rut = '12.345.678-5';
    for (const supplier_rut of [
      undefined,
      null,
      '',
      '12.345.678-4',
      'bad123456785',
    ]) {
      await post('materials', { ...input, supplier_rut }).expect(400);
    }
    const shared = {
      ...input,
      supplier_rut: rut,
      allocations: [
        { project_id: first, description: 'A', net_amount: 60 },
        { project_id: second, description: 'B', net_amount: 40 },
      ],
    };
    const saved = await create('materials', shared);
    expect(saved.supplier_rut).toBe('12345678-5');
    await post('materials', shared).expect(409);
    const path = 'materials/' + saved.id;
    await patch(path, { expected_version: 1, supplier_rut: null }).expect(400);
    await patch(path, {
      expected_version: 1,
      supplier_rut: '12.345.678-4',
    }).expect(400);
    expect((await dashboard('2024-02')).purchases).toMatchObject({
      documents_count: 1,
      net_amount: 100,
      iva_credit: 19,
    });
    expect(
      (await get('reports/tax?period=2024-02')).body.purchases.iva_credit,
    ).toBe(19);
    expect(
      (await get('reports/projects/' + first)).body.costs.actual_materials_net,
    ).toBe(60);
    expect(
      (await get('reports/projects/' + second)).body.costs.actual_materials_net,
    ).toBe(40);
    for (const document_type of ['RECEIPT', 'DISPATCH_GUIDE', 'OTHER']) {
      await create('materials', { ...input, document_type });
    }
    expect((await dashboard('2024-02')).purchases.iva_credit).toBe(19);
    await patch(path, {
      expected_version: 1,
      document_type: 'RECEIPT',
      supplier_rut: null,
    }).expect(200);
    await patch(path, { expected_version: 2, document_type: 'INVOICE' }).expect(
      400,
    );
    await patch(path, {
      expected_version: 2,
      document_type: 'INVOICE',
      supplier_rut: rut,
    }).expect(200);
    await expect(
      db.query('UPDATE purchase_documents SET supplier_rut=NULL WHERE id=$1', [
        saved.id,
      ]),
    ).rejects.toMatchObject({
      driverError: { constraint: 'chk_purchase_invoice_rut' },
    });
  });

  it('rounds half pesos with hundredths and rejects invalid or overflowing lines', async () => {
    const line = {
      description: 'Trabajo',
      item_number: 1,
      quantity: 0.29,
      unit_price: 50,
      total: 15,
    };
    const created = await create('projects', {
      ...projectData(),
      details: [line],
    });
    const edit = (fields: object) =>
      patch('projects/' + created.id, {
        expected_version: 1,
        details: [{ ...line, ...fields }],
      });
    await edit({ total: 14 }).expect(400);
    await edit({ quantity: 0.291 }).expect(400);
    await edit({
      quantity: 99999999.99,
      unit_price: 2147483647,
      total: 2147483647,
    }).expect(400);
    await edit({
      quantity: 1,
      unit_price: 2147483648,
      total: 2147483648,
    }).expect(400);
    await edit({
      quantity: 1,
      unit_price: 2147483647,
      total: 2147483647,
    }).expect(200);
    await create('projects', {
      ...projectData(),
      details: [
        { ...line, quantity: 99999999.99, unit_price: 1, total: 100000000 },
      ],
    });
  });

  it('checks every civil date on POST and PATCH before conversion', async () => {
    const project_id = await project();
    const inputs: [string, object, string[]][] = [
      ['projects', projectData(), ['date']],
      [
        'materials',
        { ...purchaseData(project_id), document_type: 'OTHER' },
        ['purchase_date'],
      ],
      [
        'invoices',
        { project_id, sii_number: 421, issue_date: '2024-01-01', ...amounts },
        ['issue_date', 'due_date', 'paid_at', 'credit_note_date'],
      ],
      ['debts', { ...debt, period: '2025-09' }, ['due_date', 'paid_at']],
    ];
    const dates = [
      '2026-02-30',
      '2026-04-31',
      '2025-02-29',
      '2025-1-01',
      '2025-01-01T00:00:00Z',
      '0000-01-01',
      1712345678901,
    ];
    for (const [route, input, fields] of inputs) {
      for (const field of fields) {
        const bad = { [field]: '2026-02-30' };
        const response = await post(route, { ...input, ...bad }).expect(400);
        expect(response.body.message).toContain(
          field + ' must be a valid date in YYYY-MM-DD format',
        );
        for (const value of dates) {
          const data =
            route === 'debts'
              ? { [field]: value }
              : { [field]: value, expected_version: 1 };
          const result = await patch(route + '/' + randomUUID(), data).expect(
            400,
          );
          expect(result.body.message).toContain(
            field + ' must be a valid date in YYYY-MM-DD format',
          );
        }
      }
    }
  }, 15000);

  it('searches literal names or partial RUTs and pages deterministically across equal timestamps', async () => {
    const other = await create('clients', {
      name: 'Prueba 100XXA',
      rut: '11.111.111-1',
    });
    const third = await create('clients', {
      name: 'Empresa',
      rut: '10.000.013-K',
    });
    const search = async (value: string) =>
      (await get('clients').query({ search: value }).expect(200)).body;
    for (const value of [
      'prueba 100%',
      '%',
      '_',
      '12.345',
      '12345',
      '678-5',
      '123456785',
    ]) {
      const result = await search(value);
      expect(result.meta.total).toBe(1);
      expect(result.data[0].id).toBe(clientId);
    }
    expect((await search('013k')).data[0].id).toBe(third.id);
    expect((await search('empresa')).meta.total).toBe(1);
    expect((await search('missing')).meta.total).toBe(0);
    await db.query("UPDATE clients SET created_at = '2025-01-01'");
    const ids = [];
    for (let offset = 0; offset < 3; offset++) {
      const page = (
        await get('clients').query({ limit: 1, offset }).expect(200)
      ).body;
      expect(page.meta).toEqual({ limit: 1, offset, total: 3 });
      ids.push(page.data[0].id);
    }
    expect(ids).toEqual(
      [clientId, other.id, third.id].sort((a, b) => a.localeCompare(b)),
    );
  });

  it('does not expose database error details for duplicate registrations', async () => {
    const result = await post('auth/register', {
      email: 'final@example.com',
      password: 'ValidPass123',
      full_name: 'Test User',
    }).expect(400);
    expect(result.body.message).toBe('A user with that email already exists');
  });

  it.each(['projects', 'invoices', 'purchases', 'debts'])(
    'retains unlinked %s files but refuses downloads',
    async (folder) => {
      const route = folder === 'purchases' ? 'materials' : folder;
      const id =
        folder === 'projects'
          ? await project()
          : folder === 'invoices'
            ? (
                await create('invoices', {
                  project_id: await project(),
                  issue_date: '2024-01-01',
                  ...amounts,
                })
              ).id
            : folder === 'purchases'
              ? (
                  await create('materials', {
                    ...purchaseData(await project()),
                    document_type: 'OTHER',
                  })
                ).id
              : (await create('debts', { ...debt, period: '2025-12' })).id;
      const pdf = Buffer.from('%PDF-1.7');
      const upload = await api
        .post(prefix + 'files/' + folder + '/' + id)
        .set('Authorization', auth)
        .query(folder === 'debts' ? {} : { expected_version: 1 })
        .attach('file', pdf, 'test.pdf')
        .expect(201);
      const { url, file_name, version } = upload.body;
      const local = join(process.cwd(), 'static', 'uploads', folder, file_name);
      const root = await mkdtemp(join(process.cwd(), '.inventory-test-'));
      const directory = join(root, folder);
      const copy = join(directory, file_name);
      await mkdir(directory);
      await writeFile(copy, pdf);
      try {
        await api.get(url).set('Authorization', auth).expect(200);
        expect(await inventory(db, root)).toMatchObject([
          {
            folder,
            file: file_name,
            bytes: pdf.length,
            referenced: true,
            record_id: id,
          },
        ]);
        await api
          .delete(prefix + route + '/' + id)
          .set('Authorization', auth)
          .query(folder === 'debts' ? {} : { expected_version: version })
          .expect(200);
        const result = await api
          .get(url)
          .set('Authorization', auth)
          .expect(404);
        expect(result.body.message).toBe('File not found');
        expect(await readFile(local)).toEqual(pdf);
        expect(await inventory(db, root)).toMatchObject([
          {
            folder,
            file: file_name,
            referenced: false,
            record_id: null,
            age_days: expect.any(Number),
          },
        ]);
      } finally {
        await unlink(local);
        await unlink(copy);
        await rmdir(directory);
        await rmdir(root);
      }
    },
  );

  it('lets the seeded administrator replace a six-character login password', async () => {
    const config = app.get(ConfigService);
    const currentPassword = config.getOrThrow<string>('ADMIN_PASSWORD');
    const newPassword = randomUUID();
    await patch('auth/change-password', {
      currentPassword,
      newPassword,
    }).expect(200);
    await get('auth/check-status').expect(401);
    const login = await api
      .post(prefix + 'auth/login')
      .send({
        email: config.getOrThrow<string>('ADMIN_EMAIL'),
        password: newPassword,
      })
      .expect(201);
    auth = 'Bearer ' + login.body.token;
  });
});

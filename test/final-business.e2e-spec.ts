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
import { legacyDraft } from './legacy-invoice';
import { AppModule } from '../src/app.module';
import { getChileTodayString } from '../src/common/utils/date.util';
import { configureApi } from '../src/config/api.config';
import source from '../src/config/typeorm.config';
import { inventory } from '../src/files/inventory';
import { CommercialDecisions1798000000000 } from '../src/database/migrations/1798000000000-CommercialDecisions';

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
    details: [
      {
        item_number: 1,
        description: 'Work',
        quantity: 1,
        unit_price: 100,
        total: 100,
      },
    ],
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

  it('separates registered budgets, outstanding work and issued amounts across installments', async () => {
    const ids: string[] = [];
    try {
      for (const status of [
        'PENDING',
        'COMPLETED',
        'COMPLETED',
        'COMPLETED',
        'PAID',
        'CANCELLED',
      ]) {
        const [row] = await db.query(
          `INSERT INTO projects(client_id,sheet,date,title,status,total_cost,total_net,created_at)
          VALUES ($1,$2,'2024-02-01','Budget',$3,100,100,'2024-03-01 02:30:00+00') RETURNING id`,
          [clientId, sheet++, status],
        );
        ids.push(row.id);
      }
      const issue = async (
        idx: number,
        n: number,
        sii: number | null,
        status: string,
        net: number,
        vat: number,
      ) => {
        await db.query(
          `INSERT INTO invoices(project_id,installment_number,sii_number,issue_date,due_date,status,paid_at,net_amount,iva_amount,total_amount,credit_note_number,credit_note_date)
        VALUES ($1,$2,$3,'2024-02-02','2024-03-02',$4, $5, $6,$7,$8,$9,$10)`,
          [
            ids[idx],
            n,
            sii,
            status,
            status === 'PAID' ? '2024-02-03' : null,
            net,
            vat,
            net + vat,
            status === 'CANCELLED' ? 501 : null,
            status === 'CANCELLED' ? '2024-02-04' : null,
          ],
        );
      };
      await issue(1, 1, null, 'PENDING', 100, 19);
      await issue(1, 2, 701, 'CANCELLED', 100, 19);
      await issue(2, 1, 702, 'PAID', 40, 8);
      await issue(3, 1, 703, 'PENDING', 60, 11);
      await issue(3, 2, 704, 'PENDING', 40, 8);
      await issue(4, 1, 705, 'PAID', 100, 19);
      expect(await dashboard('2024-02')).toMatchObject({
        budgets: {
          registered_count: 6,
          registered_net: 600,
          pending_net: 100,
          unbilled_count: 1,
          remaining_count: 2,
          remaining_total: 190,
        },
        projects: { PENDING: 1, COMPLETED: 3, PAID: 1, CANCELLED: 1 },
        billing: { issued_total: 286, paid_total: 167 },
        collections: { pending_count: 2, total_receivable: 119 },
      });
      await issue(3, 3, 706, 'PENDING', 10, 2);
      expect((await dashboard('2024-03')).budgets).toMatchObject({
        registered_count: 0,
        registered_net: 0,
        remaining_total: 190,
      });
      await db.query(
        "UPDATE projects SET status='COMPLETED', total_net=200,total_cost=200 WHERE id=$1",
        [ids[0]],
      );
      expect((await dashboard('2024-02')).budgets).toMatchObject({
        registered_net: 700,
        pending_net: 0,
        unbilled_count: 2,
        remaining_total: 428,
      });
    } finally {
      await db.query('DELETE FROM invoices WHERE project_id=ANY($1::uuid[])', [
        ids,
      ]);
      await db.query('DELETE FROM projects WHERE id=ANY($1::uuid[])', [ids]);
    }
  });

  it('keeps forecasts separate from invoices and collections through edits and rounding', async () => {
    const id = (await create('projects', projectData())).id;
    const read = async () => (await get('projects/' + id).expect(200)).body;
    try {
      expect(await read()).toMatchObject({
        payment_modality: 'SINGLE_PAYMENT',
        payment_plan: [{ amount: 119, expected_date: null }],
        invoices: [],
        progress: { issued: 0, paid: 0 },
      });
      for (const payment_plan of [
        [],
        [{ amount: 118 }],
        [{ amount: 119, expected_date: '2026-02-30' }],
        [{ amount: 119.5 }],
        [{ amount: 118 }, { amount: 1 }],
        null,
      ])
        await patch('projects/' + id, {
          expected_version: 1,
          payment_plan,
        }).expect(400);
      const advance = [
        { amount: 36, expected_date: '2026-02-28' },
        { amount: 83, expected_date: null },
      ];
      await patch('projects/' + id, {
        expected_version: 1,
        payment_modality: 'DOWN_PAYMENT',
        payment_plan: advance,
      }).expect(200);
      expect(await read()).toMatchObject({
        payment_modality: 'DOWN_PAYMENT',
        payment_plan: advance,
        version: 2,
        invoices: [],
      });
      await post('invoices', {
        project_id: id,
        sii_number: 8142,
        installment_number: 3,
        issue_date: '2026-02-01',
        ...amounts,
      }).expect(400);
      await patch('projects/' + id, {
        expected_version: 2,
        payment_modality: 'INSTALLMENTS',
      }).expect(200);
      expect(
        (await read()).payment_plan.map((p: { amount: number }) => p.amount),
      ).toEqual([40, 40, 39]);
      await patch('projects/' + id, {
        expected_version: 3,
        payment_plan: [
          { amount: 30 },
          { amount: 40 },
          { amount: 49, expected_date: '2026-05-20' },
        ],
      }).expect(200);
      await patch('projects/' + id, {
        expected_version: 4,
        title: 'Ajuste',
      }).expect(200);
      expect(await read()).toMatchObject({
        payment_modality: 'INSTALLMENTS',
        payment_plan: [
          { amount: 30 },
          { amount: 40 },
          { amount: 49, expected_date: '2026-05-20' },
        ],
        invoices: [],
        progress: { issued: 0, paid: 0 },
      });
      await db.query(
        "UPDATE projects SET payment_plan=NULL,payment_modality='DOWN_PAYMENT' WHERE id=$1",
        [id],
      );
      await db.query(
        "INSERT INTO invoices(project_id,installment_number,issue_date,due_date,net_amount,iva_amount,total_amount) VALUES ($1,3,'2025-02-01','2025-03-01',10,2,12)",
        [id],
      );
      const prior = await read();
      await patch('projects/' + id, {
        expected_version: 5,
        title: 'Histórico',
      }).expect(200);
      await patch('projects/' + id, {
        expected_version: 6,
        payment_plan: advance,
      }).expect(400);
      expect(await read()).toMatchObject({
        payment_plan: null,
        invoices: prior.invoices,
      });
    } finally {
      await db.query('DELETE FROM invoices WHERE project_id=$1', [id]);
      await db.query('DELETE FROM projects WHERE id=$1', [id]);
    }
  });

  it('alerts once per missing monthly account, tracks both kinds of deadlines and counts actual debts once', async () => {
    const today = getChileTodayString();
    const period = today.slice(0, 7);
    const onDay = (delta: number) =>
      new Date(Date.parse(today) + delta * 86400000).toISOString().slice(0, 10);
    const previous = new Date(Date.parse(period + '-01') - 86400000)
      .toISOString()
      .slice(0, 7);
    const provider = 'Prueba mensual';
    const alerts = async () =>
      (await get('reports/notifications?accounts=1').expect(200)).body.filter(
        (a: { account: unknown }) => a.account,
      );
    const current = { ...debt, provider, period, due_date: today };
    try {
      await post('debts', { ...current, recurrence: 'OTHER' }).expect(400);
      const old = await create('debts', {
        ...current,
        period: previous,
        is_paid: true,
      });
      await create('debts', {
        ...current,
        period: previous,
        recurrence: 'ONE_TIME',
        provider: 'Unica',
        is_paid: true,
      });
      const once = await create('debts', {
        ...current,
        recurrence: 'ONE_TIME',
        due_date: onDay(-1),
      });
      expect(await alerts()).toMatchObject([
        { id: once.id, kind: 'account_overdue' },
        { id: old.id, kind: 'account_missing' },
      ]);
      await patch('debts/' + old.id, { recurrence: 'ONE_TIME' }).expect(200);
      expect(await alerts()).toMatchObject([
        { id: once.id, kind: 'account_overdue' },
      ]);
      await patch('debts/' + old.id, { recurrence: 'MONTHLY' }).expect(200);
      const monthly = await create('debts', {
        ...current,
        provider: ' PRUEBA  MENSUAL ',
      });
      await post('debts', current).expect(409);
      await patch('debts/' + once.id, { recurrence: 'MONTHLY' }).expect(409);
      const soon = await create('debts', {
        ...current,
        recurrence: 'ONE_TIME',
        due_date: onDay(7),
      });
      const later = await create('debts', {
        ...current,
        recurrence: 'ONE_TIME',
        due_date: onDay(8),
      });
      expect(await alerts()).toMatchObject([
        { id: once.id, kind: 'account_overdue' },
        { id: monthly.id, kind: 'account_today' },
        { id: soon.id, kind: 'account_soon' },
      ]);
      expect(await dashboard(period)).toMatchObject({
        outstanding: {
          count: 4,
          amount: 4800,
          today_count: 1,
          overdue_count: 1,
        },
        debts: { pending_count: 4, pending_amount: 4800 },
      });
      await patch('debts/' + once.id, { is_paid: true }).expect(200);
      expect((await alerts()).map((a: { id: string }) => a.id)).toEqual([
        monthly.id,
        soon.id,
      ]);
      expect((await dashboard(period)).outstanding).toMatchObject({
        count: 3,
        amount: 3600,
        overdue_count: 0,
      });
      await patch('debts/' + once.id, { is_paid: false }).expect(200);
      expect((await alerts()).map((a: { id: string }) => a.id)).toEqual([
        once.id,
        monthly.id,
        soon.id,
      ]);
      expect(later.recurrence).toBe('ONE_TIME');
    } finally {
      await db.query(
        'DELETE FROM debts WHERE lower(provider)=lower($1) OR provider=$2',
        [provider, 'Unica'],
      );
    }
  });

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

  it('requires a positive SII number before creating any invoice', async () => {
    const project_id = await project();
    const data = { project_id, issue_date: '2026-04-10', ...amounts };
    for (const sii_number of [undefined, null, '', 0, -1, 1.5, 2147483648]) {
      const result = await post('invoices', { ...data, sii_number }).expect(
        400,
      );
      if (sii_number == null)
        expect(result.body.message).toContain(
          'Ingresa el número SII de la factura.',
        );
    }
    expect((await get('projects/' + project_id)).body.invoices).toEqual([]);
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
    const path = 'invoices/' + (await legacyDraft(db, data));
    const draft = (await get(path).expect(200)).body;
    expect(draft).toMatchObject({
      version: 1,
      is_draft: true,
      status: 'PENDING',
    });
    await legacyDraft(db, data);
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
      reference_text: 'Draft',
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
    expect((await get('reports/collections')).body.items[0]).toMatchObject({
      invoice_id: draft.id,
      project: { payment_modality: 'SINGLE_PAYMENT' },
    });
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
      excess_confirmation: { project_id, budget: 119, previous: 0, total: 238 },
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
      total_net: 15,
      details: [line],
    });
    const edit = (fields: object) =>
      patch('projects/' + created.id, {
        expected_version: 1,
        total_cost: (fields as { total?: number }).total ?? 15,
        total_net: (fields as { total?: number }).total ?? 15,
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
      total_net: 100000000,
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
            ? await legacyDraft(db, {
                project_id: await project(),
                issue_date: '2024-01-01',
                due_date: '2024-01-31',
                ...amounts,
              })
            : folder === 'purchases'
              ? (
                  await create('materials', {
                    ...purchaseData(await project()),
                    document_type: 'OTHER',
                  })
                ).id
              : (await create('debts', { ...debt, period: '2025-12' })).id;
      const pdf = Buffer.from('%PDF-1.7\n%%EOF');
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

  it('022 completes 4855 with an additional, a paid invoice missing its PDF and $1 outstanding', async () => {
    const input = {
      ...projectData(),
      sheet: 4855,
      total_net: 243600,
      details: [
        { ...projectData().details[0], unit_price: 243600, total: 243600 },
      ],
    };
    const row = await create('projects', input);
    await create('projects', {
      ...input,
      additional_number: 1,
      parent_project_id: row.id,
    });
    await db.query(
      "UPDATE projects SET pdf_path='/api/v1/files/projects/synthetic.pdf' WHERE id=$1",
      [row.id],
    );
    await create('invoices', {
      project_id: row.id,
      sii_number: 123123,
      issue_date: '2026-11-12',
      paid_at: '2026-11-13',
      status: 'PAID',
      net_amount: 243600,
      iva_amount: 46283,
      total_amount: 289883,
    });
    const path = 'projects/' + row.id;
    const current = (await get(path).expect(200)).body;
    expect(current.progress).toMatchObject({
      difference: 1,
      missing: 1,
      paid: 289883,
    });
    for (const value of [null, 'true', false, true]) {
      await patch(path, {
        status: 'COMPLETED',
        expected_version: current.version,
        work_completed_confirmation: value,
      }).expect(400);
    }
    const result = await patch(path, {
      status: 'COMPLETED',
      expected_version: current.version,
    });
    expect(result.body).toMatchObject({
      status: 'COMPLETED',
      version: current.version + 1,
    });
    await patch(path, {
      status: 'PENDING',
      expected_version: current.version,
    }).expect(409);
    const close = {
      status: 'PAID',
      work_completed_confirmation: true,
      expected_version: 2,
      adjustment_confirmation: { amount: 1, reason: 'Redondeo' },
    };
    await patch(path, close).expect(400);
    const upload = await api
      .post(prefix + 'files/invoices/' + current.invoices[0].id)
      .set('Authorization', auth)
      .query({ expected_version: 1 })
      .attach('file', Buffer.from('%PDF-1.7\n%%EOF'), 'invoice.pdf')
      .expect(201);
    try {
      await patch(path, {
        ...close,
        work_completed_confirmation: undefined,
      }).expect(400);
      await patch(path, {
        ...close,
        adjustment_confirmation: { amount: -1, reason: 'Error' },
      }).expect(400);
      await patch(path, {
        ...close,
        adjustment_confirmation: { amount: 1, reason: '   ' },
      }).expect(400);
      const alerts = async () =>
        (await get('reports/notifications?details=1').expect(200)).body.filter(
          (a: { id: string }) => a.id === row.id,
        );
      expect(await alerts()).toContainEqual(
        expect.objectContaining({ kind: 'adjustable', amount: 1 }),
      );
      const attempts = await Promise.all([
        patch(path, close),
        patch(path, close),
      ]);
      expect(attempts.map((r) => r.status).sort((a, b) => a - b)).toEqual([
        200, 409,
      ]);
      const closed = attempts.find((r) => r.status === 200)!.body;
      expect(await alerts()).toEqual([]);
      expect(closed.progress).toMatchObject({
        paid: 289883,
        pending_payment: 0,
        pending_invoice: 0,
      });
      const edited = (
        await patch(path, { title: 'Revisión', expected_version: 3 }).expect(
          200,
        )
      ).body;
      expect(edited.active_closure_adjustment).toMatchObject({
        difference: 1,
        active: true,
      });
      expect(
        (await get('reports/notifications').expect(200)).body.some(
          (a: { id: string }) => a.id === row.id,
        ),
      ).toBe(false);
      const reopened = (
        await patch(path, { status: 'COMPLETED', expected_version: 4 }).expect(
          200,
        )
      ).body;
      expect(reopened.active_closure_adjustment).toBeNull();
      expect(reopened.closure_adjustments).toMatchObject([
        { active: false, difference: 1 },
      ]);
      await patch('invoices/' + current.invoices[0].id, {
        expected_version: 2,
        status: 'PENDING',
        paid_at: null,
      }).expect(200);
      await patch(path, { ...close, expected_version: 5 }).expect(400);
    } finally {
      await unlink(
        join(
          process.cwd(),
          'static',
          'uploads',
          'invoices',
          upload.body.file_name,
        ),
      );
    }
    const empty = await project();
    await patch('projects/' + empty, {
      status: 'COMPLETED',
      expected_version: 1,
    }).expect(200);
  });

  it.each([0, 1, -1, 500, -500, 1000, -1000, 1001, -1001])(
    '022 checks a signed difference of %i at closure',
    async (difference) => {
      const [row] = await db.query(
        "INSERT INTO projects(client_id,sheet,date,title,status,total_cost,total_net) VALUES ($1,$2,'2026-01-01','Prueba','COMPLETED',10000,10000) RETURNING id",
        [clientId, sheet++],
      );
      const invoice = await create('invoices', {
        project_id: row.id,
        sii_number: 900000 + sheet,
        issue_date: '2026-01-01',
        status: 'PAID',
        paid_at: '2026-01-02',
        net_amount: 10000,
        iva_amount: 1900 - difference,
        total_amount: 11900 - difference,
        ...(difference < 0 && {
          excess_confirmation: {
            project_id: row.id,
            budget: 11900,
            previous: 0,
            total: 11900 - difference,
          },
        }),
      });
      const upload = await api
        .post(prefix + 'files/invoices/' + invoice.id)
        .set('Authorization', auth)
        .query({ expected_version: 1 })
        .attach('file', Buffer.from('%PDF-1.7\n%%EOF'), 'invoice.pdf')
        .expect(201);
      try {
        const path = 'projects/' + row.id;
        const close = {
          expected_version: 1,
          status: 'PAID',
          work_completed_confirmation: true,
        };
        if (difference) await patch(path, close).expect(400);
        if (Math.abs(difference) > 1000) {
          await patch(path, {
            ...close,
            adjustment_confirmation: {
              amount: Math.sign(difference) * 1000,
              reason: 'Fuera de rango',
            },
          }).expect(400);
          return;
        }
        const payload = {
          ...close,
          adjustment_confirmation: difference
            ? { amount: difference, reason: 'Redondeo' }
            : undefined,
        };
        const result = await patch(path, payload).expect(200);
        expect(result.body.progress.paid).toBe(11900 - difference);
        expect(result.body.active_closure_adjustment?.difference ?? 0).toBe(
          difference,
        );
      } finally {
        await unlink(
          join(
            process.cwd(),
            'static',
            'uploads',
            'invoices',
            upload.body.file_name,
          ),
        );
      }
    },
  );

  it('022 serializes additional folios and isolates their finances', async () => {
    const input = { ...projectData(), sheet: 4454 };
    const root = await create('projects', input);
    const extra = {
      ...input,
      additional_number: 1,
      parent_project_id: root.id,
    };
    const results = await Promise.all([
      post('projects', extra),
      post('projects', extra),
    ]);
    expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
      201, 409,
    ]);
    const child = (await get('projects/4454-1').expect(200)).body;
    expect(child.parent_project.id).toBe(root.id);
    await post('projects', { ...extra, sheet: 4455 }).expect(400);
    await post('projects', {
      ...extra,
      additional_number: 2,
      parent_project_id: child.id,
    }).expect(400);
    await create('projects', { ...extra, additional_number: 2 });
    await patch('projects/' + child.id, {
      expected_version: 1,
      client_id: randomUUID(),
    }).expect(400);
    await patch('projects/' + child.id, {
      expected_version: 1,
      status: 'COMPLETED',
    }).expect(200);
    await create('invoices', {
      project_id: child.id,
      issue_date: '2026-01-01',
      sii_number: 445401,
      ...amounts,
    });
    const original = (await get('projects/4454').expect(200)).body;
    expect(original).toMatchObject({
      version: 1,
      status: 'PENDING',
      invoices: [],
      progress: { invoiced: 0 },
    });
    expect(original.related_projects).toHaveLength(2);
    expect((await get('projects?search=4454')).body.meta.total).toBe(3);
    expect(
      (await get('projects?search=4454-1')).body.data.map(
        (p: { commercial_sheet: string }) => p.commercial_sheet,
      ),
    ).toEqual(['4454-1']);
    await api
      .delete(prefix + 'projects/' + root.id)
      .set('Authorization', auth)
      .query({ expected_version: 1 })
      .expect(400);
  });

  it('022 filters, counts and paginates commercial numbers before slicing', async () => {
    const input = {
      ...projectData(),
      sheet: 9999,
      title: 'Tabla022',
      date: '2026-12-01',
    };
    const root = await create('projects', input);
    for (const additional_number of [10, 2])
      await create('projects', {
        ...input,
        status: 'COMPLETED',
        additional_number,
        parent_project_id: root.id,
      });
    await create('projects', { ...input, sheet: 9998 });
    await create('invoices', {
      ...amounts,
      project_id: root.id,
      issue_date: input.date,
      sii_number: 999901,
    });
    const url = 'projects?search=Tabla022&month=12&year=2026&limit=2';
    const first = (await get(url + '&order=DESC').expect(200)).body;
    expect(first).toMatchObject({
      meta: { total: 4 },
      counts: { PENDING: 2, COMPLETED: 2 },
      data: [
        {
          commercial_sheet: '9999',
          billing: { gross: 119, invoiced: 119, paid: 0, numbers: [999901] },
        },
        { commercial_sheet: '9999-2' },
      ],
    });
    expect(
      (await get(url + '&order=DESC&offset=2')).body.data[0].commercial_sheet,
    ).toBe('9999-10');
    expect((await get(url + '&order=ASC&status=PENDING')).body).toMatchObject({
      meta: { total: 2 },
      counts: { COMPLETED: 2 },
      data: [{ sheet: 9998 }, { sheet: 9999 }],
    });
    expect(
      (await get(url.replace('month=12', 'month=11') + '&order=DESC')).body.meta
        .total,
    ).toBe(0);
  });

  it('022 alerts use Chilean dates, drafts, upcoming and undated installments', async () => {
    const day = (d: number) =>
      new Date(Date.parse(getChileTodayString()) + d * 86400000)
        .toISOString()
        .slice(0, 10);
    const row = await create('projects', {
      ...projectData(),
      status: 'COMPLETED',
      payment_modality: 'INSTALLMENTS',
      payment_plan: [
        { amount: 40, expected_date: day(-1) },
        { amount: 40, expected_date: day(7) },
        { amount: 39, expected_date: null },
      ],
    });
    const alerts = async () =>
      (await get('reports/notifications?details=1').expect(200)).body.filter(
        (a: { id: string }) => a.id === row.id,
      );
    const draftId = await legacyDraft(db, {
      project_id: row.id,
      issue_date: day(-4),
      due_date: day(-1),
      net_amount: 34,
      iva_amount: 6,
      total_amount: 40,
    });
    expect(await alerts()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'plan_overdue',
          days: -1,
          invoice_id: draftId,
          amount: 40,
        }),
        expect.objectContaining({ kind: 'plan_soon', days: 7, installment: 2 }),
        expect.objectContaining({
          kind: 'plan_undated',
          days: null,
          installment: 3,
        }),
      ]),
    );
    await patch('invoices/' + draftId, {
      sii_number: 908871,
      expected_version: 1,
    }).expect(200);
    const kinds = (await alerts()).map((a: { kind: string }) => a.kind);
    expect(kinds.sort((a: string, b: string) => a.localeCompare(b))).toEqual([
      'missing_pdf',
      'overdue',
      'plan_soon',
      'plan_undated',
    ]);
  });
  it('persists operational completion independently of financial closure, including required orders', async () => {
    await patch('clients/' + clientId, { requires_order: true }).expect(200);
    const data = {
      ...projectData(),
      total_net: 780000,
      details: [
        { ...projectData().details[0], unit_price: 780000, total: 780000 },
      ],
    };
    const p = await create('projects', data);
    await patch('clients/' + clientId, { requires_order: false }).expect(200);
    const alerts = async () =>
      (await get('reports/notifications?details=1')).body.filter(
        (a: { id: string }) => a.id === p.id,
      );
    const path = 'projects/' + p.id;
    const result = await patch(path, {
      status: 'COMPLETED',
      expected_version: 1,
    }).expect(200);
    expect(result.body).toMatchObject({
      requires_order: true,
      status: 'COMPLETED',
      version: 2,
      progress: { paid: 0, pending_invoice: 928200, pending_payment: 0 },
    });
    expect(
      await db.query('SELECT status,version FROM projects WHERE id=$1', [p.id]),
    ).toEqual([{ status: 'COMPLETED', version: 2 }]);
    expect((await get('projects/' + p.sheet)).body.status).toBe('COMPLETED');
    expect(await alerts()).toMatchObject([{ kind: 'missing_order' }]);
    await patch(path, {
      status: 'PAID',
      expected_version: 2,
      work_completed_confirmation: true,
    }).expect(400);
    await patch(path, { requires_order: false, expected_version: 2 }).expect(
      200,
    );
    expect(await alerts()).toMatchObject([
      { kind: 'unbilled', amount: 928200 },
    ]);
    await patch(path, { status: 'PENDING', expected_version: 2 }).expect(409);
    await create('invoices', {
      project_id: p.id,
      sii_number: 812345,
      issue_date: '2026-01-01',
      ...amounts,
    });
    const remaining = (await alerts()).filter((a: { kind: string }) =>
      ['unbilled', 'partial', 'plan_undated'].includes(a.kind),
    );
    expect(remaining).toMatchObject([{ kind: 'partial', amount: 928081 }]);
  });

  it('serializes simultaneous issues, recalculates excess and excludes the edited invoice', async () => {
    const p = await project();
    const invoice = { project_id: p, issue_date: '2026-01-01', ...amounts };
    const responses = await Promise.all(
      [8111, 8112].map((sii_number) =>
        post('invoices', { ...invoice, sii_number }),
      ),
    );
    expect(responses.map((r) => r.status).sort((a, b) => a - b)).toEqual([
      201, 409,
    ]);
    const winner = responses.find((r) => r.status === 201)!.body;
    const loser = responses.find((r) => r.status === 409)!.body;
    expect(loser.code).toBe('BILLING_EXCESS');
    await post('invoices', {
      ...invoice,
      sii_number: 8113,
      excess_confirmation: loser.calculation,
    }).expect(201);
    const edit = {
      net_amount: 100000,
      iva_amount: 0,
      total_amount: 100000,
      expected_version: 1,
    };
    const path = 'invoices/' + winner.id;
    const first = await patch(path, edit).expect(409);
    expect(first.body.calculation).toEqual({
      project_id: p,
      budget: 119,
      previous: 119,
      total: 100119,
    });
    expect((await get(path)).body.total_amount).toBe(119);
    const another = await post('invoices', {
      ...invoice,
      sii_number: 8114,
      excess_confirmation: loser.calculation,
    }).expect(409);
    expect(another.body.calculation.previous).toBe(238);
    await patch(path, {
      ...edit,
      excess_confirmation: first.body.calculation,
    }).expect(200);
    const destination = await project();
    const move = await patch(path, {
      project_id: destination,
      expected_version: 2,
    }).expect(409);
    expect(move.body.calculation.previous).toBe(0);
    await patch(path, {
      project_id: destination,
      expected_version: 2,
      ...amounts,
    }).expect(200);
    expect((await get('projects/' + p)).body.progress.invoiced).toBe(119);
    expect((await get('projects/' + destination)).body.progress.invoiced).toBe(
      119,
    );
    await post('invoices', {
      ...invoice,
      project_id: await project(),
      sii_number: 8113,
    }).expect(409);
  });

  it('isolates occurrence preferences by authenticated user and renews them on reopening', async () => {
    const email = 'member@example.org',
      password = 'Synthetic023';
    const user = await create('auth/register', {
      email,
      password,
      full_name: 'Test member',
    });
    expect(user.roles).toEqual(['user']);
    const login = async () =>
      'Bearer ' +
      (
        await api
          .post(prefix + 'auth/login')
          .send({ email, password })
          .expect(201)
      ).body.token;
    const [one, two] = await Promise.all([login(), login()]);
    await api
      .post(prefix + 'auth/register')
      .set('Authorization', one)
      .send({})
      .expect(403);
    const day = (d: number) =>
      new Date(Date.parse(getChileTodayString()) + d * 86400000)
        .toISOString()
        .slice(0, 10);
    const p = await project();
    await api
      .patch(prefix + 'projects/' + p)
      .set('Authorization', one)
      .send({ expected_version: 1, status: 'COMPLETED' })
      .expect(200);
    const invoice = (
      await api
        .post(prefix + 'invoices')
        .set('Authorization', two)
        .send({
          ...amounts,
          project_id: p,
          sii_number: 8117,
          issue_date: day(-22),
          due_date: day(8),
        })
        .expect(201)
    ).body;
    const path = 'reports/notifications';
    const notice = async (token: string) =>
      (
        await api
          .get(prefix + path + '?details=1')
          .set('Authorization', token)
          .expect(200)
      ).body.find(
        (a: { invoice_id: string; kind: string }) =>
          a.invoice_id === invoice.id && a.kind !== 'missing_pdf',
      );
    const set = (occurrence: string, state: string, extra = {}) =>
      api
        .patch(prefix + path)
        .set('Authorization', one)
        .send({ occurrence, state, ...extra });
    expect(await notice(one)).toBeUndefined();
    let version = 1;
    const change = (fields: object) =>
      api
        .patch(prefix + 'invoices/' + invoice.id)
        .set('Authorization', two)
        .send({ expected_version: version++, ...fields })
        .expect(200);
    await change({ due_date: day(7) });
    const { occurrence } = await notice(one);
    expect(occurrence).toMatch(/^[a-f0-9]{64}$/);
    await set(occurrence, 'seen', { user_id: user.id }).expect(400);
    const revisions = async (token: string) =>
      (
        await api
          .get(prefix + 'reports/changes')
          .set('Authorization', token)
          .expect(200)
      ).body;
    const previous = await revisions(auth);
    await set(occurrence, 'seen').expect(200);
    expect((await revisions(two)).personal).toBeDefined();
    expect(await revisions(auth)).toEqual(previous);
    expect(await notice(two)).toMatchObject({
      kind: 'soon',
      state: 'seen',
      days: 7,
    });
    await set(occurrence, 'hidden').expect(200);
    expect((await notice(two)).state).toBe('hidden');
    expect((await notice(auth)).state).toBeNull();
    await set(occurrence, 'active').expect(200);
    expect((await notice(two)).state).toBeNull();
    for (const d of [1, 0, -1]) {
      await change({ due_date: day(d) });
      expect(await notice(one)).toMatchObject({
        days: d,
        kind: d === 1 ? 'soon' : d === 0 ? 'today' : 'overdue',
        state: null,
      });
    }
    const overdue = (await notice(one)).occurrence;
    await set(overdue, 'hidden').expect(200);
    await change({ status: 'PAID' });
    expect(await notice(one)).toBeUndefined();
    await change({ status: 'PENDING' });
    expect((await notice(two)).occurrence).not.toBe(overdue);
    expect((await notice(two)).state).toBeNull();
    await change({
      status: 'CANCELLED',
      credit_note_number: 982,
      credit_note_date: day(0),
    });
    expect(await notice(one)).toBeUndefined();
  }, 15000);
  it('checks edit snapshots under the client and debt row locks', async () => {
    const clientPath = 'clients/' + clientId;
    const before = (await get(clientPath).expect(200)).body;
    const current = (
      await patch(clientPath, {
        expected_updated_at: before.updated_at,
        name: 'Updated client',
      }).expect(200)
    ).body;
    expect(current.name).toBe('Updated client');
    await patch(clientPath, {
      expected_updated_at: before.updated_at,
      name: 'Stale client',
    }).expect(409);
    const service = await create('debts', {
      ...debt,
      provider: 'Concurrent service',
      recurrence: 'ONE_TIME',
    });
    const path = 'debts/' + service.id;
    await delay(5);
    await patch(path, {
      expected_updated_at: service.updated_at,
      amount: 4100,
    }).expect(200);
    await patch(path, {
      expected_updated_at: service.updated_at,
      amount: 200,
    }).expect(409);
    expect((await get(path)).body.amount).toBe(4100);
  });

  it('024 filters by civil commercial date independently of edits, invoices and payments', async () => {
    const work = await create('projects', {
      ...projectData(),
      title: 'Historial024',
      date: '2026-08-31',
    });
    const find = async (year: number, month: number, order = 'DESC') =>
      (
        await get(
          `projects?search=Historial024&year=${year}&month=${month}&order=${order}`,
        ).expect(200)
      ).body;
    const check = async (
      date: string,
      absentYear: number,
      absentMonth: number,
    ) => {
      const [year, month] = date.split('-').map(Number);
      for (const order of ['ASC', 'DESC']) {
        expect(await find(year, month, order)).toMatchObject({
          meta: { total: 1 },
          data: [{ id: work.id, date }],
        });
      }
      expect(await find(absentYear, absentMonth)).toMatchObject({
        meta: { total: 0 },
        data: [],
      });
    };
    const update = async (changes: Record<string, string>) => {
      const path = 'projects/' + work.id;
      const current = (await get(path).expect(200)).body;
      await patch(path, {
        expected_version: current.version,
        ...changes,
      }).expect(200);
    };
    await check('2026-08-31', 2026, 12);
    await update({ title: 'Historial024 revisado' });
    await create('invoices', {
      ...amounts,
      project_id: work.id,
      sii_number: 924081,
      issue_date: '2026-10-01',
      due_date: '2026-10-30',
      status: 'PAID',
      paid_at: '2026-11-04',
    });
    await check('2026-08-31', 2026, 10);
    expect((await find(2026, 11)).meta.total).toBe(0);
    await update({ date: '2026-09-01' });
    await check('2026-09-01', 2026, 8);
    await update({ date: '2025-12-31' });
    await check('2025-12-31', 2026, 1);
    await update({ date: '2026-01-01' });
    await check('2026-01-01', 2025, 12);
  });

  it('keeps pending, partial and full commercial terms separate from paid invoices', async () => {
    const base = projectData();
    const work = await create('projects', {
      ...base,
      sheet: 4517,
      total_net: 198000,
      utilities: 33000,
      markup_bps: 2000,
      requires_order: false,
      details: [{ ...base.details[0], unit_price: 165000, total: 165000 }],
      status: 'COMPLETED',
    });
    const path = 'projects/' + work.id;
    const endpoint = path + '/commercial-decisions';
    const read = async () => (await get(path).expect(200)).body;
    const terms = (p: { version: number; billing_revision: string }) => ({
      expected_version: p.version,
      billing_revision: p.billing_revision,
    });
    const discount = {
      action: 'DISCOUNT',
      reason: 'Acuerdo por el precio base',
      agreement_type: 'VERBAL',
      final_total: 196350,
      confirmed: true,
    };
    const close = { status: 'PAID', work_completed_confirmation: true };
    const invoice = await create('invoices', {
      project_id: work.id,
      sii_number: 94517,
      issue_date: '2026-11-12',
      paid_at: '2026-11-13',
      status: 'PAID',
      net_amount: 165000,
      iva_amount: 31350,
      total_amount: 196350,
    });
    const stale = terms(await read());
    const pdf = Buffer.from('%PDF-1.7\n%%EOF');
    const uploaded = (
      await api
        .post(prefix + 'files/invoices/' + invoice.id)
        .set('Authorization', auth)
        .query({ expected_version: 1 })
        .attach('file', pdf, 'invoice.pdf')
        .expect(201)
    ).body;
    const files = [
      join(process.cwd(), 'static', 'uploads', 'invoices', uploaded.file_name),
    ];
    try {
      const current = await read();
      const before = await dashboard('2026-11');
      const alerts = async () =>
        (
          await get('reports/notifications?details=1&accounts=1').expect(200)
        ).body.filter((a: { id: string }) => a.id === work.id);
      await api.get(prefix + endpoint).expect(401);
      await api
        .post(prefix + endpoint)
        .send({ ...terms(current), ...discount })
        .expect(401);
      expect(
        (await post(endpoint, { ...stale, ...discount }).expect(409)).body.code,
      ).toBe('VERSION_CONFLICT');
      for (const invalid of [
        { confirmed: false },
        { confirmed: undefined },
        { reason: '   ' },
        { agreement_type: 'NO' },
        { agreement_type: undefined },
        { final_total: 1.5 },
        { final_total: -1 },
        { final_total: undefined },
        { final_total: 235620 },
        { actor_id: work.id },
      ]) {
        await post(endpoint, {
          ...terms(current),
          ...discount,
          ...invalid,
        }).expect(400);
      }
      expect(
        (
          await post(endpoint, {
            ...terms(current),
            ...discount,
            final_total: 196349,
          }).expect(409)
        ).body.code,
      ).toBe('BELOW_INVOICED');
      await patch(path, { ...terms(current), ...close }).expect(400);
      // Removing the 20% markup in the closure itself would bypass the agreement.
      const rewritten = await patch(path, {
        ...terms(current),
        ...close,
        total_net: 165000,
        utilities: 0,
        markup_bps: 0,
      }).expect(400);
      expect(rewritten.body.code).toBe('CLOSURE_BUDGET_CHANGE');
      expect((await read()).total_net).toBe(198000);
      expect((await get(endpoint)).body).toEqual([]);
      const later = {
        ...terms(current),
        action: 'COLLECT_LATER',
        reason: 'Se cobrará el recargo',
      };
      const attempts = await Promise.all([
        post(endpoint, later),
        post(endpoint, later),
      ]);
      expect(attempts.map((r) => r.status).sort((a, b) => a - b)).toEqual([
        201, 409,
      ]);
      const a = await read();
      expect(a.progress).toMatchObject({
        gross: 235620,
        pending_invoice: 39270,
        pending_payment: 0,
        paid: 196350,
      });
      expect(
        (await patch(path, { ...terms(a), ...close }).expect(400)).body.code,
      ).toBe('COMMERCIAL_PENDING');
      const review = await create(endpoint, {
        ...terms(a),
        action: 'REVIEW',
        reason: 'Revisar con el cliente',
      });
      expect(review.progress.pending_invoice).toBe(39270);
      const form = () =>
        api
          .post(prefix + endpoint)
          .set('Authorization', auth)
          .field({
            ...terms(review),
            ...discount,
            agreement_type: 'WRITTEN',
            final_total: 210000,
            confirmed: 'true',
          });
      await form()
        .attach('file', Buffer.from('not a pdf'), 'invalid.pdf')
        .expect(400);
      const c = (await form().attach('file', pdf, 'agreement.pdf').expect(201))
        .body;
      const history = (await get(endpoint).expect(200)).body;
      const proof = history[0].pdf_path;
      files.push(
        join(
          process.cwd(),
          'static',
          'uploads',
          'projects',
          proof.split('/').at(-1),
        ),
      );
      await api.get(proof).expect(401);
      await api.get(proof).set('Authorization', auth).expect(200);
      expect(
        await inventory(db, join(process.cwd(), 'static', 'uploads')),
      ).toContainEqual(
        expect.objectContaining({
          record_id: work.id,
          referenced: true,
          file: proof.split('/').at(-1),
        }),
      );
      expect(history[0]).toMatchObject({
        previous_total: 235620,
        discount: 25620,
        final_total: 210000,
        agreement_type: 'WRITTEN',
        actor_id: expect.any(String),
        recorded_at: expect.any(String),
        confirmed: true,
      });
      expect(c.progress).toMatchObject({
        pending_invoice: 13650,
        invoiced: 196350,
        paid: 196350,
      });
      expect(c.total_net).toBe(198000);
      expect(
        (await get('projects?search=4517').expect(200)).body.data,
      ).toContainEqual(
        expect.objectContaining({
          id: work.id,
          billing: expect.objectContaining({ gross: 210000 }),
        }),
      );
      const after = await dashboard('2026-11');
      expect(after.budgets.remaining_total).toBe(
        before.budgets.remaining_total - 25620,
      );
      expect(after.billing).toEqual(before.billing);
      expect(after.collections).toEqual(before.collections);
      expect(after.tax_balance).toEqual(before.tax_balance);
      expect(
        (await get('reports/' + path).expect(200)).body.billing,
      ).toMatchObject({
        pending_to_invoice_total: 13650,
        pending_collection: 0,
        commercial: { discount: 25620 },
      });
      expect(
        (await get('reports/clients/' + clientId).expect(200)).body.summary
          .total_commercial_discount,
      ).toBe(25620);
      expect(await alerts()).toContainEqual(
        expect.objectContaining({ kind: 'partial', amount: 13650 }),
      );
      expect(
        (await patch(path, { ...terms(c), ...close }).expect(400)).body.code,
      ).toBe('OUTSIDE_TOLERANCE');
      await patch(path, {
        expected_version: c.version,
        total_net: 198000,
      }).expect(409);
      const b = await create(endpoint, { ...terms(c), ...discount });
      expect(b.commercial).toMatchObject({
        original_total: 235620,
        discount: 39270,
        final_total: 196350,
      });
      expect(b.invoices).toEqual(current.invoices);
      expect(b.progress).toMatchObject({ pending_invoice: 0, can_close: true });
      expect(await alerts()).toContainEqual(
        expect.objectContaining({ kind: 'settled' }),
      );
      const excess = await post('invoices', {
        project_id: work.id,
        issue_date: '2026-11-13',
        sii_number: 94518,
        ...amounts,
      }).expect(409);
      expect(excess.body.calculation.budget).toBe(196350);
      expect(excess.body.message).toContain('precio final acordado');
      const closed = (await patch(path, { ...terms(b), ...close }).expect(200))
        .body;
      expect(closed.active_closure_adjustment).toBeNull();
      const revert = {
        action: 'REVERT',
        reason: 'Reponer precio original',
        confirmed: true,
      };
      await post(endpoint, { ...terms(closed), ...revert }).expect(409);
      const reopened = (
        await patch(path, {
          expected_version: closed.version,
          status: 'COMPLETED',
        }).expect(200)
      ).body;
      const restored = await create(endpoint, {
        ...terms(reopened),
        ...revert,
      });
      expect(restored.progress.pending_invoice).toBe(39270);
      expect(restored.invoices).toEqual(current.invoices);
      const rows = (await get(endpoint)).body;
      expect(rows.map((r: { action: string }) => r.action)).toEqual([
        'REVERT',
        'DISCOUNT',
        'DISCOUNT',
        'REVIEW',
        'COLLECT_LATER',
      ]);
      expect(rows[1]).toMatchObject({
        pdf_path: null,
        agreement_type: 'VERBAL',
        previous_total: 210000,
      });
      await api.get(proof).set('Authorization', auth).expect(200);
      const minor = await create(endpoint, {
        ...terms(restored),
        ...discount,
        final_total: 197350,
      });
      const smallClose = { ...terms(minor), ...close };
      await patch(path, smallClose).expect(400);
      await patch(path, {
        ...smallClose,
        adjustment_confirmation: { amount: 999, reason: 'Redondeo' },
      }).expect(400);
      const paid = (
        await patch(path, {
          ...smallClose,
          adjustment_confirmation: { amount: 1000, reason: 'Redondeo' },
        }).expect(200)
      ).body;
      expect(paid.active_closure_adjustment.difference).toBe(1000);
      expect(paid.commercial.final_total).toBe(197350);
      expect(paid.progress.paid).toBe(196350);
      expect(paid.progress.pending_invoice).toBe(0);
      await expect(
        db.transaction((manager) =>
          new CommercialDecisions1798000000000().down(manager.queryRunner!),
        ),
      ).rejects.toThrow('Preserve commercial decisions');
    } finally {
      for (const file of files) await unlink(file);
    }
  }, 30000);

  it('does not erase unpaid bills or waive required PDFs or orders', async () => {
    const work = await create('projects', {
      ...projectData(),
      status: 'COMPLETED',
      requires_order: false,
    });
    const path = 'projects/' + work.id;
    const invoice = await create('invoices', {
      project_id: work.id,
      sii_number: 94519,
      issue_date: '2026-11-12',
      net_amount: 80,
      iva_amount: 15,
      total_amount: 95,
    });
    const decision = {
      action: 'DISCOUNT',
      agreement_type: 'OTHER',
      confirmed: true,
      reason: 'Ajuste',
      final_total: 95,
    };
    const close = async (code: string) => {
      const p = (await get(path)).body;
      const attempt = await patch(path, {
        expected_version: p.version,
        billing_revision: p.billing_revision,
        status: 'PAID',
        work_completed_confirmation: true,
      }).expect(400);
      expect(attempt.body.code).toBe(code);
    };
    const state = (await get(path)).body;
    const input = {
      ...decision,
      expected_version: state.version,
      billing_revision: state.billing_revision,
    };
    await post(path + '/commercial-decisions', {
      ...input,
      final_total: 94,
    }).expect(409);
    const adjusted = await create(path + '/commercial-decisions', input);
    expect(adjusted.progress.pending_payment).toBe(95);
    await close('UNPAID_INVOICE');
    await patch('invoices/' + invoice.id, {
      expected_version: invoice.version,
      status: 'PAID',
      paid_at: '2026-11-13',
    }).expect(200);
    await close('INVOICE_PDF');
    await db.query(
      "UPDATE invoices SET pdf_path='/api/v1/files/invoices/unavailable.pdf' WHERE id=$1",
      [invoice.id],
    );
    await close('INVOICE_PDF');
    await patch(path, {
      expected_version: adjusted.version,
      requires_order: true,
    }).expect(200);
    await close('ORDER_REQUIRED');
  });

  it('finds accented folio text without conflating ñ, identifiers or literal wildcards', async () => {
    const client = await create('clients', {
      name: 'CÓRDOVA',
      rut: '22.222.222-2',
    });
    const input = {
      ...projectData(),
      client_id: client.id,
      title: 'Instalacio\u0301n de tuberías 50%_A',
      work_place: 'Ñuñoa, Edificio Águila',
      date: '2026-08-04',
      status: 'COMPLETED',
    };
    const first = await create('projects', input);
    const second = await create('projects', {
      ...input,
      sheet: sheet++,
      status: 'PENDING',
    });
    const find = async (search: string, filters: object = {}) =>
      (
        await get('projects')
          .query({ search, order: 'ASC', ...filters })
          .expect(200)
      ).body;
    for (const term of [
      'CÓRDOVA',
      'CORDOVA',
      'cordova',
      'Córdova',
      'cordov',
      'Co\u0301rdova',
      'cordóva',
      'instalacion',
      'TUBERIAS',
      'águila',
      'AGUILA',
      'ñuñoa',
      'N\u0303UN\u0303OA',
      'aguila   cordov instalac',
      '50%_A',
    ]) {
      expect(await find(term)).toMatchObject({
        meta: { total: 2 },
        data: [{ id: first.id }, { id: second.id }],
      });
    }
    for (const term of [
      'nunoa',
      'nUÑoa',
      'ñunoa',
      'cordov 50%_B',
      'cordov 50__A',
      'cordov 50%X',
    ])
      expect((await find(term)).meta.total).toBe(0);
    expect(
      await find('córdov aguila', {
        month: 8,
        year: 2026,
        order: 'DESC',
        limit: 1,
        offset: 1,
      }),
    ).toMatchObject({
      meta: { total: 2 },
      counts: { PENDING: 1, COMPLETED: 1 },
      data: [
        {
          id: first.id,
          client: { name: 'CÓRDOVA' },
          title: first.title,
          work_place: input.work_place,
        },
      ],
    });
    expect((await find('COrdova', { status: 'PENDING' })).data).toMatchObject([
      { id: second.id },
    ]);
    expect((await find('cordova', { month: 9 })).meta.total).toBe(0);
    expect((await find('22.222.222-2')).meta.total).toBe(2);
    expect((await find('#' + first.sheet)).data[0].id).toBe(first.id);
    await db.query(
      "INSERT INTO project_orders(project_id,number,date,pdf_path) VALUES ($1,'ÓC-88302','2026-08-05','/api/v1/files/orders/example.pdf')",
      [first.id],
    );
    expect((await find('ÓC-88302')).data[0].id).toBe(first.id);
    expect((await find('OC-88302')).meta.total).toBe(0);
    await create('invoices', {
      ...amounts,
      project_id: first.id,
      issue_date: '2026-08-06',
      sii_number: 8830291,
    });
    expect((await find('8830291')).data[0].id).toBe(first.id);
  });
});

import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApi } from '../src/config/api.config';
import source from '../src/config/typeorm.config';
import { DocumentStorage } from '../src/files/document-storage';
import { inventory } from '../src/files/inventory';

describe('Operation recovery with PostgreSQL and private synthetic files', () => {
  const database = 'erp_recovery_' + randomUUID().replaceAll('-', '');
  if (
    source.options.type !== 'postgres' ||
    process.env.DB_HOST !== '127.0.0.1' ||
    process.env.ERP_RESTORE_TEST !== '1'
  )
    throw Error('Disposable PostgreSQL required');
  const server = new DataSource({
    ...source.options,
    database: 'postgres',
    entities: [],
    migrations: [],
    installExtensions: false,
  });
  const db = new DataSource({ ...source.options, database });
  const objects = new Map<string, Buffer>();
  const storage = {
    put: (f: string, n: string, data: Buffer) => objects.set(f + '/' + n, data),
    hasFile: (f: string, n: string) => objects.has(f + '/' + n),
    open: (f: string, n: string) => Readable.from([objects.get(f + '/' + n)]),
    async *list(f: string) {
      for (const [path, b] of objects)
        if (path.startsWith(f + '/'))
          yield {
            name: path.slice(f.length + 1),
            mtime: new Date(),
            size: b.length,
          };
    },
  };
  let app: INestApplication<App>,
    api: ReturnType<typeof request>,
    auth: string,
    client_id: string,
    created = false;
  const prefix = '/api/v1/';
  const post = (path: string, data: object, key?: string) => {
    const req = api
      .post(prefix + path)
      .set('Authorization', auth)
      .set('X-ERP-Client-Version', '0.2.4');
    if (key) req.set('Idempotency-Key', key);
    return req.send(data);
  };
  const get = (path: string) =>
    api.get(prefix + path).set('Authorization', auth);
  const upload = (path: string, v: number) =>
    api
      .post(prefix + 'files/' + path)
      .query({ expected_version: v })
      .set('Authorization', auth);
  const pdf = Buffer.from('%PDF-1.7 synthetic\n%%EOF');
  const row = (sheet: number) => ({
    client_id,
    sheet,
    title: 'Mantención',
    work_place: 'Oficina Norte',
    date: '2026-10-01',
    total_net: 600000,
    requires_order: false,
    details: [
      {
        item_number: 1,
        description: 'Obra',
        quantity: 1,
        unit_price: 600000,
        total: 600000,
      },
    ],
  });
  const project = async (sheet: number, changes = {}) =>
    (await post('projects', { ...row(sheet), ...changes }).expect(201)).body;
  const bill = (project_id: string, sii_number?: number) => ({
    project_id,
    sii_number,
    issue_date: '2026-10-02',
    net_amount: 600000,
    iva_amount: 114000,
    total_amount: 714000,
  });
  const review = async (folio: string, data = {}) =>
    (await post('projects/review', { folio, ...data }).expect(200)).body;
  const counters = async () =>
    Promise.all(
      [
        'reports/dashboard?period=2026-10',
        'reports/changes',
        'reports/notifications?details=1&accounts=1',
        'reports/collections',
        'reports/tax?period=2026-10',
      ].map(async (path) => (await get(path).expect(200)).body),
    );
  beforeAll(async () => {
    await server.initialize();
    await server.query('CREATE DATABASE "' + database + '"');
    created = true;
    await db.initialize();
    await db.runMigrations();
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(getDataSourceToken())
      .useValue(db)
      .overrideProvider(DocumentStorage)
      .useValue(storage)
      .compile();
    app = mod.createNestApplication();
    configureApi(app);
    await app.init();
    api = request(app.getHttpServer());
    const login = await api
      .post(prefix + 'auth/login')
      .send({
        email: process.env.ADMIN_EMAIL,
        password: process.env.ADMIN_PASSWORD,
      })
      .expect(201);
    auth = 'Bearer ' + login.body.token;
    client_id = (
      await post('clients', { name: 'Cliente A', rut: '12345678-5' }).expect(
        201,
      )
    ).body.id;
  }, 30000);
  afterAll(async () => {
    try {
      await app?.close();
      if (db.isInitialized) await db.destroy();
      if (created) await server.query('DROP DATABASE "' + database + '"');
    } finally {
      if (server.isInitialized) await server.destroy();
    }
  }, 15000);

  it('does not commit a partial create, replays current versions and preserves tombstones', async () => {
    await post('projects', row(4600), 'bad key').expect(400);
    const p = await project(4600);
    const duplicate = await post('projects', row(4600)).expect(409);
    expect(duplicate.body.existing).toEqual({ id: p.id, version: 1 });
    expect(duplicate.headers['x-request-id']).toBeTruthy();
    expect((await review('4686')).state).toBe('NOT_FOUND');
    await db.query(`CREATE FUNCTION fail_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic interruption'; END $$;
      CREATE TRIGGER fail_receipt BEFORE INSERT ON creation_receipts FOR EACH ROW EXECUTE FUNCTION fail_receipt()`);
    try {
      await post('projects', row(4686), 'lost-4686').expect(500);
    } finally {
      await db.query(
        'DROP TRIGGER fail_receipt ON creation_receipts; DROP FUNCTION fail_receipt()',
      );
    }
    expect((await review('4686')).project).toBeNull();
    // Discard the first successful response as if the connection ended after commit.
    await post('projects', row(4686), 'lost-4686').expect(201);
    const found = await review('4686');
    expect(found.creation_confirmed).toBeUndefined();
    expect(
      (
        await post('projects/review', { folio: '4686' }, 'lost-4686').expect(
          200,
        )
      ).body.creation_confirmed,
    ).toBe(true);
    expect(
      (await post('projects/review', { folio: '4686' }, 'other').expect(200))
        .body.creation_confirmed,
    ).toBe(false);
    await post('projects/review', { folio: '4686' }, 'bad key').expect(400);
    expect(found.action).toBe('RESUME_ATTACHMENT');
    const { id } = found.project;
    await api
      .patch(prefix + 'projects/' + id)
      .set('Authorization', auth)
      .send({ expected_version: 1, title: 'Edición posterior' })
      .expect(200);
    const replay = await post(
      'projects',
      {
        ...Object.fromEntries(Object.entries(row(4686)).reverse()),
        payment_modality: 'SINGLE_PAYMENT',
        status: 'PENDING',
        general_expenses: 0,
      },
      'lost-4686',
    ).expect(201);
    expect(replay.body).toMatchObject({
      id,
      version: 2,
      title: 'Edición posterior',
    });
    await post(
      'projects',
      { ...row(4686), work_place: 'Sur' },
      'lost-4686',
    ).expect(409);
    expect(
      (
        await post(
          'projects',
          { ...row(4686), total_net: 1 },
          'lost-4686',
        ).expect(409)
      ).body.code,
    ).toBe('IDEMPOTENCY_CONFLICT');
    await upload('projects/' + id, 2)
      .attach('file', pdf, 'quote.pdf')
      .expect(201);
    expect((await review('4686')).state).toBe('COMPLETE');
    expect(
      (
        await db.query('SELECT count(*)::int n FROM projects WHERE sheet=4686')
      )[0].n,
    ).toBe(1);
    const removed = await post('projects', row(4687), 'removed').expect(201);
    await api
      .delete(prefix + 'projects/' + removed.body.id)
      .set('Authorization', auth)
      .query({ expected_version: 1 })
      .expect(200);
    expect(
      (await post('projects', row(4687), 'removed').expect(409)).body.code,
    ).toBe('RECORD_DELETED');
  });

  it('serializes concurrent folios, invoices and orders without changing counters on retry', async () => {
    const [a, b] = await Promise.all([
      post('projects', row(4690), 'same'),
      post('projects', row(4690), 'same'),
    ]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.body.id).toBe(b.body.id);
    const race = await Promise.all([
      post('projects', row(4691)),
      post('projects', row(4691)),
    ]);
    expect(race.map((r) => r.status).sort((x, y) => x - y)).toEqual([201, 409]);
    const p = await project(4692);
    const create = () => post('invoices', bill(p.id, 4692), 'same');
    const invoices = await Promise.all([create(), create()]);
    expect(invoices.map((r) => r.status)).toEqual([201, 201]);
    expect(invoices[0].body.id).toBe(invoices[1].body.id);
    const saved = await review('4692', { sii_number: 4692 });
    expect(
      (await post('projects/review', { sii_number: 4692 }, 'same').expect(200))
        .body.creation_confirmed,
    ).toBe(true);
    expect(saved.action).toBe('RESUME_ATTACHMENT');
    await upload('invoices/' + saved.invoice.id, 1)
      .attach('file', pdf, 'invoice.pdf')
      .expect(201);
    const before = await counters();
    expect((await create().expect(201)).body.version).toBe(2);
    expect(
      (await post('invoices', bill(p.id, 4692)).expect(409)).body.existing.id,
    ).toBe(saved.invoice.id);
    expect(
      (await post('invoices', bill(p.id, 4693), 'same').expect(409)).body.code,
    ).toBe('IDEMPOTENCY_CONFLICT');
    expect(
      (
        await post(
          'invoices',
          { ...bill(p.id, 4692), total_amount: 1 },
          'same',
        ).expect(409)
      ).body.code,
    ).toBe('IDEMPOTENCY_CONFLICT');
    await upload('invoices/' + saved.invoice.id, 2)
      .attach('file', pdf, 'renamed.pdf')
      .expect(201);
    expect(await counters()).toEqual(before);
    const oc = () =>
      api
        .post(prefix + 'files/orders/' + p.id)
        .set('Authorization', auth)
        .field('number', 'CHL0008086686')
        .field('date', '2026-10-01')
        .attach('file', pdf, 'oc.pdf');
    const count = objects.size;
    const orders = await Promise.all([oc(), oc()]);
    expect(objects.size).toBe(count + 1);
    expect(orders.find((r) => r.status === 409)?.body.existing.id).toBe(
      orders.find((r) => r.status === 201)?.body.id,
    );
    const drafts = await Promise.all([
      post('invoices', bill(p.id)),
      post('invoices', bill(p.id)),
    ]);
    expect(drafts.map((r) => r.status)).toEqual([400, 400]);
    const noKeys = await Promise.all([
      post('invoices', bill(a.body.id, 4700)),
      post('invoices', bill(a.body.id, 4700)),
    ]);
    expect(noKeys.map((r) => r.status).sort((x, y) => x - y)).toEqual([
      201, 409,
    ]);
  }, 20000);

  it('scopes invoice retries to the authenticated user, including nullable fields', async () => {
    const credentials = {
      email: 'operator@example.org',
      password: 'Local1' + randomUUID(),
    };
    await post('auth/register', {
      ...credentials,
      full_name: 'Operador de prueba',
    }).expect(201);
    const login = await api
      .post(prefix + 'auth/login')
      .send(credentials)
      .expect(201);
    const operator = 'Bearer ' + login.body.token;
    const owned = await post('projects', row(4695), 'shared-key').expect(201);
    const cross = await api
      .post(prefix + 'projects/review')
      .set('Authorization', operator)
      .set('Idempotency-Key', 'shared-key')
      .send({ folio: '4695' })
      .expect(200);
    expect(cross.body.project.id).toBe(owned.body.id);
    expect(cross.body.creation_confirmed).toBe(false);
    const p = await project(4694);
    const data = bill(p.id, 4694);
    const first = await post('invoices', data, 'invoice').expect(201);
    const replay = await post(
      'invoices',
      { ...data, reference_text: null },
      'invoice',
    ).expect(201);
    expect(replay.body.id).toBe(first.body.id);
    const second = await api
      .post(prefix + 'invoices')
      .set('Authorization', operator)
      .set('Idempotency-Key', 'invoice')
      .send(bill(owned.body.id, 4695))
      .expect(201);
    expect(second.body.id).not.toBe(first.body.id);
    await api
      .get(prefix + 'retired-documents')
      .set('Authorization', operator)
      .expect(403);
    const { project: current } = await review('4694');
    expect(current.progress).toMatchObject({
      issued: 1,
      invoiced: 714000,
      pending_payment: 714000,
    });
  });

  it('separates clients, sites, scope, additional folios, debts and SII without merging', async () => {
    await api
      .post(prefix + 'projects/review')
      .send({ folio: '4600' })
      .expect(401);
    await post('projects/review', { folio: '4600-X' }).expect(400);
    await post('projects/review', { folio: '4600', rut: '12345678-0' }).expect(
      400,
    );
    for (const sheet of [4667, 4672, 4701]) {
      const p = await project(sheet);
      const result = await review(String(sheet), {
        work_place: 'Sur',
        title: 'Trabajo distinto',
        rut: '11.111.111-1',
        project_net: 1,
      });
      expect(result.state).toBe('CONFLICT');
      expect(result.conflicts.map((x: { field: string }) => x.field)).toEqual(
        expect.arrayContaining([
          'work_place',
          'title',
          'client.rut',
          'project.total_net',
        ]),
      );
      expect((await get('projects/' + p.id)).body.version).toBe(1);
      if (sheet === 4667) {
        const extra = await project(sheet, {
          parent_project_id: p.id,
          additional_number: 2,
        });
        expect((await review('4667-2')).project.id).toBe(extra.id);
      }
    }
    const billed = await project(4454);
    await post('invoices', bill(billed.id, 181)).expect(201);
    const pending = await project(4676, { status: 'COMPLETED' });
    await post('invoices', bill(pending.id, 297)).expect(201);
    const result = await review('4676', { sii_number: 181 });
    expect(result.invoice.folio).toBe('4454');
    expect(result.closure_blockers).toContain('UNPAID_INVOICE');
    expect(result.conflicts[0].field).toBe('invoice.folio');
    expect(
      result.documents.some(
        (d: { state: string }) => d.state === 'NOT_ATTACHED',
      ),
    ).toBe(true);
    const overdue = await project(4673, {
      requires_order: true,
      status: 'COMPLETED',
    });
    await upload('projects/' + overdue.id, 1)
      .attach('file', pdf, 'quote.pdf')
      .expect(201);
    const needed = await review('4673');
    expect(needed.state).toBe('INCOMPLETE');
    expect(needed.documents).toContainEqual(
      expect.objectContaining({ kind: 'ORDER', state: 'NOT_ATTACHED' }),
    );
    const alerts = await get(
      'reports/notifications?details=1&accounts=1',
    ).expect(200);
    expect(
      alerts.body.filter(
        (a: { id: string; kind: string }) =>
          a.id === overdue.id && a.kind === 'missing_order',
      ),
    ).toHaveLength(1);
    const three = await project(4593, {
      payment_modality: 'INSTALLMENTS',
      status: 'COMPLETED',
    });
    for (const n of [1, 2])
      await post('invoices', {
        ...bill(three.id, 45930 + n),
        installment_number: n,
        net_amount: 200000,
        iva_amount: 38000,
        total_amount: 238000,
        status: 'PAID',
      }).expect(201);
    expect((await review('4593')).closure_blockers).toContain(
      'OUTSIDE_TOLERANCE',
    );
  });

  it('keeps private HES and closure reports independent from quotes and orders and restores a replacement', async () => {
    const work = await project(4699);
    const quote = (
      await upload('projects/' + work.id, 1)
        .attach('file', pdf, 'budget.pdf')
        .expect(201)
    ).body;
    const add = (id: string, kind: string, v: number, reference: string) =>
      upload('projects/' + id + '/supports', v)
        .field('kind', kind)
        .field('reference', reference)
        .attach('file', pdf, 'test.pdf');
    const report = (
      await add(work.id, 'CLOSURE_REPORT', 2, '000001').expect(201)
    ).body;
    expect(report).toMatchObject({
      version: 1,
      project_version: 3,
      reference: '000001',
      actor_id: expect.any(String),
    });
    expect(report.pdf_path).not.toBe(quote.url);
    await api.get(report.pdf_path).expect(401);
    await api.get(report.pdf_path).set('Authorization', auth).expect(200);
    await add(work.id, 'HES', 2, '000002').expect(409);
    const duplicate = await add(work.id, 'CLOSURE_REPORT', 3, '000001').expect(
      201,
    );
    expect(duplicate.body.id).toBe(report.id);
    const p = await project(4717, {
      status: 'COMPLETED',
      requires_order: true,
    });
    const support = (await add(p.id, 'HES', 1, '1000115679').expect(201)).body;
    const result = await review('4717', {
      project_net: 600000,
      project_total: 714000,
    });
    expect(result.conflicts).toEqual([]);
    expect(result.documents).toContainEqual(
      expect.objectContaining({
        kind: 'HES',
        state: 'AVAILABLE',
        reference: '1000115679',
      }),
    );
    expect(result.billing_blockers).toContain('ORDER_REQUIRED');
    expect(
      (await post('invoices', bill(p.id, 4717)).expect(400)).body.code,
    ).toBe('ORDER_REQUIRED');
    const replacement = await upload('supports/' + support.id, 1)
      .attach('file', Buffer.from('%PDF-1.7 correction\n%%EOF'), 'new.pdf')
      .expect(201);
    expect(replacement.body.version).toBe(2);
    await api.get(support.pdf_path).set('Authorization', auth).expect(404);
    const retired = (await get('retired-documents')).body.data.find(
      (r: { source_id: string }) => r.source_id === support.id,
    );
    await post('retired-documents/' + retired.id + '/restore', {
      revision: retired.revision,
      confirmed: true,
      replace: true,
    }).expect(201);
    expect(
      (await get('files/projects/' + p.id + '/supports')).body[0],
    ).toMatchObject({ version: 3, pdf_path: support.pdf_path });
    expect(
      await inventory(db, storage as unknown as DocumentStorage),
    ).toContainEqual(
      expect.objectContaining({
        folder: 'supports',
        record_id: support.id,
        referenced: true,
      }),
    );
    await expect(db.undoLastMigration()).rejects.toThrow(
      'Preserve recovery receipts',
    );
  });

  it.each([
    [4517, 39270],
    [4671, 23800],
    [4681, 40460],
    [4684, 35700],
    [4800, 0],
    [4801, 1000],
    [4802, -1000],
    [4803, 1001],
    [4804, -1001],
  ])(
    'checks folio %i and signed variance %i against real closure',
    async (sheet, difference) => {
      const p = await project(sheet, { status: 'COMPLETED' });
      const total = 714000 - difference;
      const net = Math.round(total / 1.19);
      const invoice = (
        await post('invoices', {
          ...bill(p.id, sheet + 50000),
          net_amount: net,
          iva_amount: total - net,
          total_amount: total,
          status: 'PAID',
          ...(difference < 0 && {
            excess_confirmation: {
              project_id: p.id,
              budget: 714000,
              previous: 0,
              total,
            },
          }),
        }).expect(201)
      ).body;
      await upload('invoices/' + invoice.id, 1)
        .attach('file', pdf, 'invoice.pdf')
        .expect(201);
      const state = await review(String(sheet));
      const close = (amount?: number) =>
        api
          .patch(prefix + 'projects/' + p.id)
          .set('Authorization', auth)
          .send({
            expected_version: p.version,
            billing_revision: state.project.billing_revision,
            status: 'PAID',
            work_completed_confirmation: true,
            ...(amount !== undefined && {
              adjustment_confirmation: {
                amount,
                reason: 'Redondeo confirmado',
              },
            }),
          });
      if (Math.abs(difference) > 1000) {
        expect(state.closure_blockers).toContain('OUTSIDE_TOLERANCE');
        await close().expect(400);
        await close(difference).expect(400);
      } else if (!difference) {
        await close(0).expect(400);
        await close().expect(200);
      } else {
        expect(state.needs_minor_confirmation).toBe(true);
        await close().expect(400);
        await close(-difference).expect(400);
        await close(difference).expect(200);
      }
    },
  );

  it.each([
    ['COLLECT_LATER', 39270, 33000, 95101],
    ['DISCOUNT', 13650, 11471, 95103],
  ] as const)(
    'closes %s only after billing and collecting the actual remaining balance',
    async (action, balance, net, sii) => {
      const p = await project(sii, {
        status: 'COMPLETED',
        total_net: 198000,
        utilities: 33000,
        markup_bps: 2000,
        details: [
          { ...row(sii).details[0], unit_price: 165000, total: 165000 },
        ],
      });
      const path = 'projects/' + p.id;
      const read = async () => (await get(path).expect(200)).body;
      const terms = ({
        version,
        billing_revision,
      }: {
        version: number;
        billing_revision: string;
      }) => ({ expected_version: version, billing_revision });
      const update = (body: object) =>
        api
          .patch(prefix + path)
          .set('Authorization', auth)
          .send(body);
      const close = { status: 'PAID', work_completed_confirmation: true };
      const issue = async (
        number: number,
        net_amount: number,
        total_amount: number,
        status: string,
      ) => {
        const invoice = (
          await post('invoices', {
            ...bill(p.id, number),
            net_amount,
            iva_amount: total_amount - net_amount,
            total_amount,
            status,
          }).expect(201)
        ).body;
        return (
          await upload('invoices/' + invoice.id, invoice.version)
            .attach('file', pdf, 'invoice.pdf')
            .expect(201)
        ).body;
      };
      await issue(sii, 165000, 196350, 'PAID');
      const original = await read();
      const decision = (
        await post(path + '/commercial-decisions', {
          ...terms(original),
          action,
          reason: 'Acuerdo de cobro',
          ...(action === 'DISCOUNT' && {
            final_total: 210000,
            agreement_type: 'VERBAL',
            confirmed: true,
          }),
        }).expect(201)
      ).body;
      expect(decision.progress.pending_invoice).toBe(balance);
      const last = await issue(sii + 1, net, balance, 'PENDING');
      const invoiced = await read();
      expect(invoiced.progress).toMatchObject({
        pending_invoice: 0,
        pending_payment: balance,
        paid: 196350,
      });
      expect(
        (await update({ ...terms(invoiced), ...close }).expect(400)).body.code,
      ).toBe('UNPAID_INVOICE');
      await api
        .patch(prefix + 'invoices/' + last.id)
        .set('Authorization', auth)
        .send({
          expected_version: last.version,
          status: 'PAID',
          paid_at: '2026-10-03',
        })
        .expect(200);
      const paid = await read();
      expect(paid.progress.paid).toBe(196350 + balance);
      const required = (
        await update({
          expected_version: paid.version,
          requires_order: true,
        }).expect(200)
      ).body;
      const bypass = await update({
        ...terms(required),
        ...close,
        requires_order: false,
      }).expect(400);
      expect(bypass.body.code).toBe('ORDER_REQUIRED');
      expect((await read()).requires_order).toBe(true);
      const exempt = (
        await update({
          expected_version: required.version,
          requires_order: false,
        }).expect(200)
      ).body;
      const closed = (await update({ ...terms(exempt), ...close }).expect(200))
        .body;
      expect(closed.commercial).toMatchObject({
        original_total: 235620,
        final_total: 196350 + balance,
      });
      expect(closed.active_closure_adjustment).toBeNull();
      expect(closed.invoices).toEqual(paid.invoices);
    },
  );

  it('previews SII 294 across two folios without accounting effects', async () => {
    const a = await project(4596),
      b = await project(4597);
    const other = (
      await post('clients', { name: 'Cliente B', rut: '11111111-1' }).expect(
        201,
      )
    ).body;
    const c = await project(4598, { client_id: other.id });
    const check = async (id: string, amount = 399840, sii = 294) =>
      (
        await post('invoices/validate-distribution', {
          sii_number: sii,
          total_amount: 1185240,
          allocations: [
            { project_id: a.id, amount: 785400 },
            { project_id: id, amount },
          ],
        }).expect(200)
      ).body;
    const before = await counters();
    await post('invoices/validate-distribution', {
      sii_number: 294,
      total_amount: 1185240,
      allocations: [
        { project_id: a.id, amount: 1185240 },
        { project_id: b.id, amount: 0 },
      ],
    }).expect(400);
    expect(await check(b.id)).toMatchObject({
      valid: true,
      requires_review: true,
      allocated_total: 1185240,
      issues: [],
    });
    expect((await check(b.id, 399841)).issues).toContain('TOTAL_MISMATCH');
    expect((await check(a.id)).issues).toContain('DUPLICATE_PROJECT');
    expect((await check(c.id)).issues).toContain('RECEIVER_CONFLICT');
    expect((await check(randomUUID())).issues).toContain('PROJECT_NOT_FOUND');
    await get('invoices/294').expect(404);
    expect(await counters()).toEqual(before);
    await post('invoices', bill(b.id, 90590)).expect(201);
    expect((await check(b.id, 399840, 90590)).issues).toContain('SII_EXISTS');
  });
});

import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApi } from '../src/config/api.config';
import source from '../src/config/typeorm.config';
import { InitialSchema1797278184130 } from '../src/database/migrations/1797278184130-InitialSchema';
import { AuditHardening1797280876087 } from '../src/database/migrations/1797280876087-AuditHardening';
import { AddUserSessionVersion1797304599986 } from '../src/database/migrations/1797304599986-AddUserSessionVersion';
import { FinancialRecordVersions1797336000000 } from '../src/database/migrations/1797336000000-FinancialRecordVersions';

describe('Financial record versions (e2e)', () => {
  if (source.options.type !== 'postgres')
    throw new Error('PostgreSQL required');
  const database = 'erp_versions_' + randomUUID().replaceAll('-', '');
  const server = new DataSource({
    ...source.options,
    database: 'postgres',
    entities: [],
    migrations: [],
    installExtensions: false,
  });
  const legacy = new DataSource({
    ...source.options,
    database,
    migrations: [
      InitialSchema1797278184130,
      AuditHardening1797280876087,
      AddUserSessionVersion1797304599986,
    ],
  });
  const db = new DataSource({ ...source.options, database });
  const clientId = randomUUID();
  const legacyId = randomUUID();
  const prefix = '/api/v1/';
  let created = false;
  let app: INestApplication<App>;
  let api: ReturnType<typeof request>;
  let auth: string;
  let sheet = 100;

  beforeAll(async () => {
    await server.initialize();
    await server.query(`CREATE DATABASE "${database}"`);
    created = true;
    await legacy.initialize();
    await legacy.runMigrations();
    await legacy.query(
      `INSERT INTO clients (id, rut, name) VALUES ($1, '12345678-5', 'Test')`,
      [clientId],
    );
    await legacy.query(
      `INSERT INTO projects (id, client_id, sheet, title, date, total_net)
      VALUES ($1, $2, 1, 'Legacy', '2025-01-01', 100)`,
      [legacyId, clientId],
    );
    await legacy.query(
      `INSERT INTO project_details (project_id, item_number, description, quantity, unit_price, total)
      VALUES ($1, 1, 'Original', 1.25, 80, 100)`,
      [legacyId],
    );
    await legacy.query(
      `INSERT INTO invoices (project_id, sii_number, status, issue_date, due_date, paid_at,
        credit_note_number, credit_note_date, net_amount, iva_amount, total_amount)
      VALUES ($1, 777, 'CANCELLED', '2025-01-01', '2025-01-31', '2025-01-02', 42, '2025-01-03', 100, 19, 119)`,
      [legacyId],
    );
    await legacy.query(
      `WITH receipt AS (
      INSERT INTO purchase_documents (document_number, supplier_rut, purchase_date, net_amount, iva_amount, total_amount)
      VALUES ('Legacy', '12345678-5', '2025-01-01', 100, 19, 119) RETURNING id)
      INSERT INTO materials (project_id, purchase_document_id, description, net_amount)
      SELECT $1, id, 'Original', 100 FROM receipt`,
      [legacyId],
    );

    // Simulate a legacy inconsistency in a disposable transaction only.
    const runner = legacy.createQueryRunner();
    await runner.startTransaction();
    try {
      await runner.query(
        `INSERT INTO invoices (project_id, status, issue_date, due_date,
          credit_note_number, credit_note_date, net_amount, iva_amount, total_amount)
        VALUES ($1, 'PAID', '2025-01-01', '2025-01-31', 8302, '2025-01-02', 100, 19, 119)`,
        [legacyId],
      );
      await expect(
        new FinancialRecordVersions1797336000000().up(runner),
      ).rejects.toThrow('Incompatible invoice credit notes');
      expect(await runner.hasColumn('invoices', 'version')).toBe(false);
      expect(
        await runner.query(
          'SELECT status FROM invoices WHERE credit_note_number = 8302',
        ),
      ).toEqual([{ status: 'PAID' }]);
    } finally {
      await runner.rollbackTransaction();
      await runner.release();
    }
    await legacy.destroy();
    await db.initialize();
    await db.runMigrations();

    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(getDataSourceToken())
      .useValue(db)
      .compile();
    app = module.createNestApplication({ logger: false });
    const email = 'versions@example.com';
    const password = randomUUID();
    const config = app.get(ConfigService);
    config.set('ADMIN_EMAIL', email);
    config.set('ADMIN_PASSWORD', password);
    configureApi(app);
    await app.init();
    api = request(app.getHttpServer());
    const login = await api
      .post(prefix + 'auth/login')
      .send({ email, password })
      .expect(201);
    auth = 'Bearer ' + login.body.token;
  }, 30000);

  afterAll(async () => {
    try {
      await app?.close();
      if (legacy.isInitialized) await legacy.destroy();
      if (db.isInitialized) await db.destroy();
      if (created) await server.query(`DROP DATABASE "${database}"`);
    } finally {
      if (server.isInitialized) await server.destroy();
    }
  }, 15000);

  const get = (path: string) =>
    api.get(prefix + path).set('Authorization', auth);
  const patch = (path: string, data: object) =>
    api
      .patch(prefix + path)
      .set('Authorization', auth)
      .send(data);
  const remove = (path: string, version?: number) =>
    api
      .delete(prefix + path)
      .set('Authorization', auth)
      .query({ expected_version: version });
  const post = (path: string) =>
    api.post(prefix + path).set('Authorization', auth);
  const amounts = { net_amount: 100, iva_amount: 19, total_amount: 119 };
  const details = (description: string) => [
    { item_number: 1, description, quantity: 1.25, unit_price: 80, total: 100 },
  ];
  const allocations = (project_id: string, description: string) => [
    { project_id, description, net_amount: 100 },
  ];
  const create = async (path: string, data: object) => {
    const { body } = await post(path).send(data).expect(201);
    expect(body.version).toBe(1);
    return body.id as string;
  };
  const project = () =>
    create('projects', {
      client_id: clientId,
      sheet: ++sheet,
      title: 'Job',
      date: '2025-01-01',
      total_net: 100,
      details: details('Original'),
    });
  const invoice = async () =>
    create('invoices', {
      project_id: await project(),
      issue_date: '2025-01-01',
      ...amounts,
    });
  let nextSii = 1000;
  const issuedInvoice = async () =>
    create('invoices', {
      project_id: await project(),
      sii_number: nextSii++,
      issue_date: '2025-01-01',
      ...amounts,
    });
  const purchase = async () =>
    create('materials', {
      supplier_rut: '12345678-5',
      document_number: randomUUID().slice(0, 16),
      purchase_date: '2025-01-01',
      allocations: allocations(await project(), 'Original'),
      ...amounts,
    });

  // Hold the parent only in this test connection. Both HTTP requests must reach
  // the conditional write before either can win, even on a slow test runner.
  async function race(
    table: 'invoices' | 'projects' | 'purchase_documents',
    id: string,
    first: request.Test,
    second: request.Test,
  ) {
    const gate = db.createQueryRunner();
    await gate.startTransaction();
    let responses;
    try {
      await gate.query(`SELECT id FROM "${table}" WHERE id = $1 FOR UPDATE`, [
        id,
      ]);
      responses = Promise.all([first, second]);
      const deadline = Date.now() + 4000;
      let waiting = 0;
      while (waiting < 2 && Date.now() < deadline) {
        const [row] = await db.query(
          `
          SELECT count(*)::int AS waiting FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND (query LIKE $1 OR query LIKE $2)
        `,
          [`UPDATE "${table}"%`, `DELETE FROM "${table}"%`],
        );
        waiting = row.waiting;
        if (waiting < 2) await delay(10);
      }
      expect(waiting).toBe(2);
    } finally {
      await gate.rollbackTransaction();
      await gate.release();
    }
    const [winner, loser] = (await responses).sort(
      (a, b) => a.status - b.status,
    );
    expect([winner.status, loser.status]).toEqual([200, 409]);
    expect(loser.body).toEqual({
      statusCode: 409,
      error: 'Conflict',
      code: 'VERSION_CONFLICT',
      message: 'Record has changed. Reload it before retrying.',
    });
    return winner.body;
  }

  it('migrates existing records and their children without changing the payment history', async () => {
    const { body } = await get('projects/' + legacyId).expect(200);
    expect(body).toMatchObject({
      version: 1,
      title: 'Legacy',
      total_net: 100,
      details: [{ description: 'Original', quantity: 1.25, total: 100 }],
      invoices: [
        {
          version: 1,
          status: 'CANCELLED',
          paid_at: '2025-01-02',
          credit_note_number: 42,
          ...amounts,
        },
      ],
    });
    const materials = await get('materials/project/' + legacyId).expect(200);
    expect(materials.body).toMatchObject([
      {
        description: 'Original',
        net_amount: 100,
        purchase_document: {
          version: 1,
          document_number: 'Legacy',
          ...amounts,
        },
      },
    ]);
  });

  const cancel = {
    status: 'CANCELLED',
    credit_note_number: 8302,
    credit_note_date: '2025-01-02',
    credit_note_reason: 'Test',
  };
  const pay = { status: 'PAID', paid_at: '2025-01-03' };
  it('accepts just one of cancellation and payment on the same version', async () => {
    const id = await issuedInvoice();
    const path = 'invoices/' + id;
    const winner = await race(
      'invoices',
      id,
      patch(path, { expected_version: 1, ...cancel }),
      patch(path, { expected_version: 1, ...pay }),
    );
    expect(winner.version).toBe(2);
    expect(winner).toMatchObject(
      winner.status === 'PAID'
        ? {
            ...pay,
            credit_note_number: null,
            credit_note_date: null,
            credit_note_reason: null,
          }
        : { ...cancel, paid_at: null },
    );
    await patch(path, { expected_version: 1, ...pay }).expect(409);
    expect((await get(path).expect(200)).body).toEqual(winner);
  }, 10000);

  it('keeps the prior payment when a current version is intentionally cancelled', async () => {
    const path = 'invoices/' + (await issuedInvoice());
    const paid = await patch(path, { expected_version: 1, ...pay }).expect(200);
    const cancelled = await patch(path, {
      expected_version: paid.body.version,
      ...cancel,
    }).expect(200);
    expect(cancelled.body).toMatchObject({
      ...cancel,
      version: 3,
      paid_at: pay.paid_at,
    });
    await patch(path, { expected_version: 3, ...pay }).expect(400);
    await patch(path, { expected_version: 3, credit_note_number: null }).expect(
      400,
    );
  });

  it('rejects incompatible credit notes via HTTP and PostgreSQL', async () => {
    const id = await issuedInvoice();
    const path = 'invoices/' + id;
    for (const fields of [
      { credit_note_reason: 'Invalid' },
      { ...pay, credit_note_date: '2025-01-01' },
      { status: 'CANCELLED', credit_note_number: 42 },
    ]) {
      await patch(path, { expected_version: 1, ...fields }).expect(400);
    }
    for (const change of [
      "status = 'PAID', credit_note_number = 8302",
      "status = 'CANCELLED'",
      "credit_note_reason = 'Invalid'",
    ]) {
      await expect(
        db.query(`UPDATE invoices SET ${change} WHERE id = $1`, [id]),
      ).rejects.toMatchObject({
        driverError: { code: '23514', constraint: 'chk_invoice_credit_note' },
      });
    }
    expect((await get(path).expect(200)).body).toMatchObject({
      status: 'PENDING',
      version: 1,
    });
  });

  it('exposes the corresponding versions on lists, relations and reports', async () => {
    const projectId = await project();
    const id = await create('invoices', {
      project_id: projectId,
      sii_number: nextSii++,
      issue_date: '2025-01-01',
      ...amounts,
    });
    await patch('projects/' + projectId, {
      expected_version: 1,
      title: 'Updated',
    }).expect(200);
    const invoiceRow = {
      id,
      version: 1,
      project: { id: projectId, version: 2 },
    };
    const list = await get('invoices?projectId=' + projectId).expect(200);
    expect(list.body.data).toMatchObject([invoiceRow]);
    const overdue = await get('invoices/overdue').expect(200);
    expect(overdue.body).toContainEqual(
      expect.objectContaining({ id, version: 1 }),
    );
    const report = await get('reports/collections').expect(200);
    expect(report.body.items).toContainEqual(
      expect.objectContaining({
        invoice_id: id,
        version: 1,
        project: expect.objectContaining(invoiceRow.project),
      }),
    );
    const summary = await get('reports/projects/' + projectId).expect(200);
    expect(summary.body.project).toMatchObject(invoiceRow.project);
    const client = await get('reports/clients/' + clientId).expect(200);
    expect(client.body.projects).toContainEqual(
      expect.objectContaining(invoiceRow.project),
    );
  });

  it('keeps one complete distribution across two projects on a shared purchase', async () => {
    const first = await project();
    const second = await project();
    const id = await purchase();
    const path = 'materials/' + id;
    const split = (value: number) =>
      patch(path, {
        expected_version: 1,
        notes: 'Split ' + value,
        allocations: [
          { project_id: first, net_amount: value, description: 'First' },
          {
            project_id: second,
            net_amount: 100 - value,
            description: 'Second',
          },
        ],
      });
    const winner = await race('purchase_documents', id, split(25), split(70));
    expect(winner.version).toBe(2);
    expect(['Split 25', 'Split 70']).toContain(winner.notes);
    const value = winner.notes === 'Split 25' ? 25 : 70;
    const stored = (await get(path).expect(200)).body;
    expect(stored.allocations).toHaveLength(2);
    expect(stored.allocations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          project: expect.objectContaining({ id: first }),
          net_amount: value,
        }),
        expect.objectContaining({
          project: expect.objectContaining({ id: second }),
          net_amount: 100 - value,
        }),
      ]),
    );
    await patch(path, { expected_version: 2, notes: 'Keep both' }).expect(200);
    const latest = (await get(path).expect(200)).body;
    expect(latest.version).toBe(3);
    expect(latest.allocations).toEqual(
      expect.arrayContaining(stored.allocations),
    );
  }, 10000);

  it.each([
    ['invoices', 'invoices', invoice, 'purchase_order_number'],
    ['projects', 'projects', project, 'title'],
    ['materials', 'purchase_documents', purchase, 'supplier'],
  ] as const)(
    'protects concurrent edits, fresh edits and deletion of %s',
    async (route, table, make, field) => {
      const id = await make();
      const path = route + '/' + id;
      const edit = (value: string, expected_version: number) =>
        patch(path, { expected_version, [field]: value });
      const winner = await race(table, id, edit('Alpha', 1), edit('Beta', 1));
      expect(winner.version).toBe(2);
      expect(['Alpha', 'Beta']).toContain(winner[field]);
      await edit('Stale', 1).expect(409);
      await remove(path, 1).expect(409);
      expect((await get(path).expect(200)).body).toEqual(winner);
      const fresh = await edit('Next', winner.version).expect(200);
      expect(fresh.body).toMatchObject({ [field]: 'Next', version: 3 });
      await remove(path, fresh.body.version).expect(200);
      await get(path).expect(404);
    },
    10000,
  );

  it('checks the version, pending status and SII number on invoice deletion', async () => {
    const id = await invoice();
    const path = 'invoices/' + id;
    const winner = await race(
      'invoices',
      id,
      patch(path, { expected_version: 1, sii_number: 99 }),
      remove(path, 1),
    );
    if (winner.sii_number === 99) {
      await remove(path, 2).expect(400);
      expect((await get(path).expect(200)).body).toEqual(winner);
    } else {
      await get(path).expect(404);
    }
    const paidPath = 'invoices/' + (await issuedInvoice());
    await patch(paidPath, { expected_version: 1, ...pay }).expect(200);
    await remove(paidPath, 1).expect(409);
    await remove(paidPath, 2).expect(400);
  }, 10000);

  it.each([
    ['projects', 'projects', project, 'details'],
    ['materials', 'purchase_documents', purchase, 'allocations'],
  ] as const)(
    'versions child-only changes and rolls back failed replacements of %s',
    async (route, table, make, field) => {
      const id = await make();
      const path = route + '/' + id;
      const initial = (await get(path).expect(200)).body;
      const projectId = initial.allocations?.[0].project.id;
      const replace = (
        description: string,
        expected_version: number,
        extra = {},
      ) =>
        patch(path, {
          expected_version,
          ...extra,
          [field]:
            field === 'details'
              ? details(description)
              : allocations(projectId, description),
        });
      const winner = await race(
        table,
        id,
        replace('Alpha', 1),
        replace('Beta', 1),
      );
      expect(winner.version).toBe(2);
      expect(winner.updated_at).not.toBe(initial.updated_at);
      expect(winner[field]).toHaveLength(1);
      expect(['Alpha', 'Beta']).toContain(winner[field][0].description);
      await replace('Stale', 1).expect(409);
      expect((await get(path).expect(200)).body).toEqual(winner);

      // Force the INSERT to fail after the parent UPDATE and the child DELETE.
      const children = field === 'details' ? 'project_details' : 'materials';
      await db.query(
        `ALTER TABLE ${children} ADD CONSTRAINT test_fail_insert CHECK (description <> 'Fail') NOT VALID`,
      );
      try {
        await replace(
          'Fail',
          2,
          field === 'details' ? { title: 'Lost' } : { supplier: 'Lost' },
        ).expect(500);
        expect((await get(path).expect(200)).body).toEqual(winner);
      } finally {
        await db.query(
          `ALTER TABLE ${children} DROP CONSTRAINT test_fail_insert`,
        );
      }
      const fresh = await replace('Next', 2).expect(200);
      expect(fresh.body).toMatchObject({
        version: 3,
        [field]: [{ description: 'Next' }],
      });
      if (field === 'details') {
        const cleared = await patch(path, {
          expected_version: 3,
          details: [],
        }).expect(200);
        expect(cleared.body).toMatchObject({ version: 4, details: [] });
      }
    },
    10000,
  );

  it.each([
    ['projects', 'projects', project, 'pdf_path'],
    ['invoices', 'invoices', invoice, 'pdf_path'],
    ['materials', 'purchases', purchase, 'receipt_path'],
  ] as const)(
    'requires a version on every write to existing %s, including uploads',
    async (route, folder, make, field) => {
      const id = await make();
      const path = route + '/' + id;
      await patch(path, {}).expect(400);
      for (const expected_version of [0, -1, 1.5, null, '1', 2147483648]) {
        await patch(path, { expected_version }).expect(400);
      }
      await patch(path, { version: 1, expected_version: 1 }).expect(400);
      await remove(path).expect(400);
      await remove(path, 0).expect(400);
      const upload = (version?: number) =>
        post('files/' + folder + '/' + id)
          .query({ expected_version: version })
          .attach('file', Buffer.from('%PDF-1.7'), 'sample.pdf');
      await upload().expect(400);
      const { body } = await upload(1).expect(201);
      try {
        expect(body.version).toBe(2);
        await upload(1).expect(409);
        await patch(path, { expected_version: 1 }).expect(409);
        await remove(path, 1).expect(409);
        const stored = await get(path).expect(200);
        expect(stored.body).toMatchObject({ version: 2, [field]: body.url });
        await api.get(body.url).set('Authorization', auth).expect(200);
      } finally {
        await unlink(
          join(process.cwd(), 'static', 'uploads', folder, body.file_name),
        );
      }
    },
  );
});

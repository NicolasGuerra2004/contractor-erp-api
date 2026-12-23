// Run after npm run build. Uses a temporary database on loopback only.
const { randomUUID } = require('node:crypto');
const {
  mkdirSync,
  writeFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  unlinkSync,
  rmdirSync,
} = require('node:fs');
const { tmpdir, availableParallelism } = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { DataSource } = require('typeorm');
const { NestFactory } = require('@nestjs/core');
const env = { ...process.env };
assert.equal(env.NODE_ENV, 'test');
assert.equal(env.DB_HOST, '127.0.0.1');
assert.match(env.ERP_TEST_CONTAINER, /^[a-f0-9]{64}$/);
assert.equal(
  require('node:child_process')
    .execFileSync('docker', ['port', env.ERP_TEST_CONTAINER, '5432/tcp'], {
      encoding: 'utf8',
      windowsHide: true,
    })
    .trim(),
  '127.0.0.1:' + env.DB_PORT,
);
const suffix = randomUUID().replaceAll('-', '');
const database = 'erp_smoke_' + suffix;
const role = 'erp_test_' + suffix;
Object.assign(process.env, env, {
  DB_NAME: database,
  NODE_ENV: 'test',
  ADMIN_EMAIL: 'smoke@example.com',
  ADMIN_PASSWORD: randomUUID(),
  JWT_SECRET: randomUUID(),
  DB_SSL: 'false',
});
// Seed the published schema first, then exercise the complete migration path.
const candidate = require('../dist/config/typeorm.config').default;
const { publishedMigrationFiles } = require('../dist/database/release-schema');
const source = new DataSource({
  ...candidate.options,
  migrations: publishedMigrationFiles,
});
const { AppModule } = require('../dist/app.module');
const { configureApi } = require('../dist/config/api.config');
const admin = new DataSource({
  ...source.options,
  database: 'postgres',
  entities: [],
  migrations: [],
  installExtensions: false,
});
function removeEmptyDirectory(dir) {
  try {
    rmdirSync(dir);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
async function run() {
  let dbCreated = false,
    roleCreated = false,
    app;
  const old = process.cwd();
  const root = mkdtempSync(path.join(tmpdir(), 'erp-smoke-'));
  const invoiceDir = path.join(root, 'static', 'uploads', 'invoices');
  const file = path.join(invoiceDir, 'legacy-1.pdf');
  const testFiles = [];
  const saveDir = path.join(old, 'qa.local', 'backups', suffix);
  if (process.env.ERP_RESTORE_TEST === '1')
    mkdirSync(saveDir, { recursive: true });
  const dump = path.join(saveDir, 'sample.dump');
  const rescue = path.join(saveDir, 'rescue.dump');
  const {
    backup,
    historicSQL,
    suspendWriter,
    inspect,
    checkPrivileges,
    checkedDump,
    verify,
    rollback,
  } = require('../scripts/production.cjs');
  const { applyReleaseMigration } = require('../dist/database/release-schema');
  const privileges = async (version) =>
    source.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE ' + role);
      await checkPrivileges(tx, version, role);
    });
  const url = '/api/v1/files/invoices/legacy-1.pdf';
  process.chdir(root);
  try {
    await admin.initialize();
    await admin.query('CREATE DATABASE ' + database);
    dbCreated = true;
    await admin.query('CREATE ROLE ' + role + ' NOLOGIN');
    roleCreated = true;
    await source.initialize();
    const { previous } = require('../dist/database/release-schema');
    const legacyDb = new DataSource({
      ...source.options,
      migrations: source.migrations
        .filter((m) => previous.includes(m.name ?? m.constructor.name))
        .map((m) => m.constructor),
    });
    await legacyDb.initialize();
    try {
      await legacyDb.runMigrations();
    } finally {
      await legacyDb.destroy();
    }
    await inspect(source, '0.2.4');
    const [legacy] = await source.query(`WITH c AS (
      INSERT INTO clients(name,rut) VALUES ('Historical','11111111-1') RETURNING id)
      INSERT INTO projects(client_id,sheet,date,title,status,total_cost,general_expenses,utilities,total_net)
      SELECT id,42,'2025-01-01','Test','COMPLETED',80,15,5,100 FROM c RETURNING id`);
    await source.query(
      `INSERT INTO invoices(project_id,sii_number,issue_date,due_date,paid_at,status,net_amount,iva_amount,total_amount,pdf_path)
      VALUES ($1,42,'2025-01-02','2025-01-05','2025-01-04','PAID',100,19,119,$2)`,
      [legacy.id, url],
    );
    await source.query(
      `INSERT INTO project_details(project_id,item_number,description,quantity,unit_price,total,position)
      VALUES ($1,'1.1','Test',1,80,80,3)`,
      [legacy.id],
    );
    await source.query(
      "UPDATE projects SET prepared_by='Obras',assignee='Equipo',assignee_email='test@example.com',markup_bps=2500",
    );
    await source.query(
      "UPDATE invoices SET payment_method='Crédito',reference_text='HES-1'",
    );
    await source.query(
      "INSERT INTO project_orders(project_id,number,date,pdf_path) VALUES ($1,'OC 2025','2025-01-01','/api/v1/files/orders/legacy-order.pdf')",
      [legacy.id],
    );
    await source.query(
      "INSERT INTO debts(service_type,period,amount,due_date,receipt_path) VALUES ('LUZ','2025-01',1000,'2025-01-15','/api/v1/files/debts/legacy.pdf')",
    );
    await source.query('GRANT USAGE ON SCHEMA public TO ' + role);
    await source.query(
      'GRANT SELECT,INSERT,UPDATE,DELETE ON users,projects,clients,debts,invoices,project_details,materials,purchase_documents TO ' +
        role,
    );
    await source.query('GRANT SELECT,INSERT ON project_orders TO ' + role);
    await source.query(
      `UPDATE projects SET payment_plan='[{"amount":119,"expected_date":"2025-02-01"}]'`,
    );
    await source.query("UPDATE debts SET recurrence='ONE_TIME'");
    await source.query(
      'GRANT SELECT,INSERT,UPDATE ON project_closure_adjustments TO ' + role,
    );
    await source.query(
      'GRANT SELECT,INSERT,UPDATE ON alert_cycles,change_revisions TO ' + role,
    );
    await source.query(
      'GRANT SELECT,INSERT,UPDATE,DELETE ON alert_preferences TO ' + role,
    );
    await source.query(
      'GRANT SELECT, INSERT(folder,source_id,object_url,retired_by), UPDATE(restored_at,restored_by) ON retired_documents TO ' +
        role,
    );
    await privileges('0.2.4');
    const before = await source.query(historicSQL);
    // Exercise the same maintenance gate with a disposable login on loopback.
    const { Client } = require('pg');
    const password = randomUUID();
    await source.query(
      'ALTER ROLE ' + role + " LOGIN PASSWORD '" + password + "'",
    );
    const connect = () =>
      new Client({
        host: '127.0.0.1',
        port: Number(env.DB_PORT),
        user: role,
        password,
        database,
        connectionTimeoutMillis: 5000,
      });
    const writer = connect();
    writer.on('error', () => {}); // PostgreSQL closes this session during maintenance.
    await writer.connect();
    let assertBlocked;
    try {
      await writer.query('BEGIN');
      await writer.query(
        "UPDATE projects SET title='uncommitted' WHERE id=$1",
        [legacy.id],
      );
      assertBlocked = await suspendWriter(source, role);
      await assert.rejects(writer.query('COMMIT'));
      await assert.rejects(connect().connect(), { code: '28000' });
    } finally {
      await writer.end();
    }
    console.log(
      'Temporary writer disconnected, transaction rolled back and reconnect denied',
    );

    if (process.env.ERP_RESTORE_TEST === '1') {
      await backup(source, process.env, '0.2.4', dump, env.ERP_TEST_CONTAINER);
    }
    mkdirSync(invoiceDir, { recursive: true });
    const bytes = Buffer.from('%PDF-1.7 synthetic historical fixture\n%%EOF');
    writeFileSync(file, bytes);
    assert.deepEqual(
      (await applyReleaseMigration(source)).map((m) => m.name),
      ['CommercialDecisions1798000000000', 'OperationRecovery1798100000000'],
    );
    assert.deepEqual(await applyReleaseMigration(source), []);
    await assertBlocked();
    await source.query('ALTER ROLE ' + role + ' LOGIN');
    const resumed = connect();
    await resumed.connect();
    try {
      const result = await resumed.query(
        'SELECT title FROM projects WHERE id=$1',
        [legacy.id],
      );
      assert.equal(result.rows[0].title, 'Test');
    } finally {
      await resumed.end();
    }
    await source.query('ALTER ROLE ' + role + ' NOLOGIN PASSWORD NULL');
    const grantRecovery = () =>
      source.query(
        'GRANT SELECT,INSERT ON project_commercial_decisions,creation_receipts TO ' +
          role +
          '; GRANT SELECT,INSERT,UPDATE(pdf_path,version,updated_at) ON project_supports TO ' +
          role,
      );
    await grantRecovery();
    await privileges('0.2.5');
    assert.deepEqual(await source.query(historicSQL), before);
    if (process.env.ERP_RESTORE_TEST === '1') {
      const saved = await checkedDump(dump, '0.2.4');
      await verify(source, saved);
      await backup(
        source,
        process.env,
        '0.2.5',
        rescue,
        env.ERP_TEST_CONTAINER,
      );
      await rollback(source, dump, rescue);
      await assert.rejects(rollback(source, dump, rescue));
      await inspect(source, '0.2.4');
      assert.deepEqual(await source.query(historicSQL), before);
      await applyReleaseMigration(source);
      await grantRecovery();
      await privileges('0.2.5');
      await verify(source, saved);
      // Exercise failed reversions only after the clean down/up round trip.
      await source.query("UPDATE project_orders SET number='Cambio'");
      await assert.rejects(rollback(source, dump, rescue));
      await source.query("UPDATE project_orders SET number='OC 2025'");
      await source.query("UPDATE debts SET recurrence='MONTHLY'");
      await assert.rejects(rollback(source, dump, rescue));
      await source.query("UPDATE debts SET recurrence='ONE_TIME'");
      await source.query('UPDATE projects SET payment_plan=NULL');
      await assert.rejects(rollback(source, dump, rescue));
      await source.query(
        `UPDATE projects SET payment_plan='[{"amount":119,"expected_date":"2025-02-01"}]'`,
      );
      await source.query(
        "INSERT INTO invoices(project_id,sii_number,issue_date,due_date,net_amount,iva_amount,total_amount) VALUES ($1,43,'2025-02-01','2025-03-03',100,19,119)",
        [legacy.id],
      );
      await assert.rejects(rollback(source, dump, rescue));
      await source.query('DELETE FROM invoices WHERE sii_number=43');
      // Reversing business edits does not erase alert history or revision counters.
      const [changed] = await source.query(historicSQL);
      assert.deepEqual(changed.snapshot.invoices, before[0].snapshot.invoices);
      assert.notDeepEqual(
        changed.snapshot.change_revisions,
        before[0].snapshot.change_revisions,
      );
      await assert.rejects(rollback(source, dump, rescue));
    }
    const [additional] = await source.query(
      `INSERT INTO projects(client_id,sheet,additional_number,parent_project_id,date,title,total_net)
      SELECT client_id,sheet,1,id,date,title,total_net FROM projects WHERE id=$1 RETURNING id`,
      [legacy.id],
    );
    await assert.rejects(
      source.query(
        `INSERT INTO projects(client_id,sheet,additional_number,parent_project_id,date,title,total_net)
        SELECT client_id,sheet,1,id,date,title,total_net FROM projects WHERE id=$1`,
        [legacy.id],
      ),
      { code: '23505' },
    );
    await source.query('DELETE FROM projects WHERE id=$1', [additional.id]);

    process.env.PGOPTIONS = '-c role=' + role;
    app = await NestFactory.create(AppModule, {
      logger: false,
      abortOnError: false,
    });
    configureApi(app);
    await app.listen(0, '127.0.0.1');
    const db = app.get(DataSource);
    assert.equal((await db.query('SELECT current_user'))[0].current_user, role);
    for (const sql of [
      'DELETE FROM creation_receipts WHERE false',
      'UPDATE creation_receipts SET record_id=record_id WHERE false',
      'DELETE FROM project_supports WHERE false',
      'UPDATE project_supports SET actor_id=actor_id WHERE false',
      'DELETE FROM project_orders WHERE false',
      'UPDATE project_orders SET number=number WHERE false',
      'UPDATE project_commercial_decisions SET reason=reason WHERE false',
      'DELETE FROM project_commercial_decisions WHERE false',
      'CREATE TABLE public.forbidden(id int)',
    ]) {
      await assert.rejects(db.query(sql), { code: '42501' });
    }
    const base = (await app.getUrl()) + '/api/v1/';
    const send = async (path, data, token) => {
      const form = data instanceof FormData;
      const res = await fetch(base + path, {
        method: 'POST',
        headers: {
          ...(!form && { 'Content-Type': 'application/json' }),
          ...(token && { authorization: 'Bearer ' + token }),
          ...(path === 'projects' && { 'Idempotency-Key': 'smoke-project' }),
        },
        body: form ? data : JSON.stringify(data),
      });
      assert.equal(res.status, 201);
      return res.json();
    };
    const { token } = await send('auth/login', {
      email: process.env.ADMIN_EMAIL,
      password: process.env.ADMIN_PASSWORD,
    });
    const headers = { authorization: 'Bearer ' + token };
    const close = () =>
      fetch(base + 'projects/' + legacy.id, {
        method: 'PATCH',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: 'PAID',
          expected_version: 1,
          work_completed_confirmation: true,
        }),
      });
    const read = () => fetch(new URL(url, base), { headers });
    const original = await read();
    assert.equal(original.status, 200);
    assert.ok(Buffer.from(await original.arrayBuffer()).equals(bytes));
    unlinkSync(file);
    assert.equal((await read()).status, 404);
    assert.equal((await close()).status, 400);
    writeFileSync(file, Buffer.alloc(0));
    assert.equal((await close()).status, 400);
    writeFileSync(file, bytes);
    assert.equal((await close()).status, 200);
    console.log(
      'Historical PDF, missing and empty object, closure, denied UPDATE/DELETE/DDL OK',
    );
    const client = await send(
      'clients',
      { name: 'Local test', rut: '12345678-5' },
      token,
    );
    const project = await send(
      'projects',
      {
        client_id: client.id,
        sheet: 12,
        title: 'Test',
        date: '2026-01-01',
        markup_bps: 2000,
        total_cost: 100,
        general_expenses: 20,
        total_net: 120,
        details: [
          {
            description: 'Line',
            item_number: '1.2',
            quantity: 1,
            unit_price: 100,
            total: 100,
          },
        ],
      },
      token,
    );
    const detail = await (
      await fetch(base + 'projects/' + project.id, { headers })
    ).json();
    const adjusted = await send(
      'projects/' + project.id + '/commercial-decisions',
      {
        expected_version: detail.version,
        billing_revision: detail.billing_revision,
        action: 'DISCOUNT',
        reason: 'Precio base',
        agreement_type: 'VERBAL',
        confirmed: true,
        final_total: 119,
      },
      token,
    );
    assert.equal(adjusted.progress.pending_invoice, 119);
    assert.equal(adjusted.total_net, 120);
    assert.equal(
      (await db.query('SELECT count(*)::int AS n FROM creation_receipts'))[0].n,
      1,
    );
    const review = await fetch(base + 'projects/review', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ folio: '12' }),
    });
    assert.equal(review.status, 200);
    assert.equal((await review.json()).project.id, project.id);
    console.log(
      'Commercial migration and append-only history under restricted role OK',
    );
    const { LocalDocumentStorage } = require('../dist/files/document-storage');
    const storage = new LocalDocumentStorage();
    storage.readVersion = (key) => storage.open(...key.split('/'));
    for (const key of ['orders/legacy-order.pdf', 'debts/legacy.pdf']) {
      await storage.put(...key.split('/'), bytes);
      testFiles.push(key);
    }
    const supportForm = (text) => {
      const data = new FormData();
      data.append(
        'file',
        new Blob([text], { type: 'application/pdf' }),
        'hes.pdf',
      );
      return data;
    };
    const originalHes = '%PDF-1.7 original\n%%EOF';
    const correctedHes = '%PDF-1.7 updated\n%%EOF';
    const hes = supportForm(originalHes);
    hes.append('kind', 'HES');
    hes.append('reference', '000012');
    const added = await send(
      'files/projects/' +
        project.id +
        '/supports?expected_version=' +
        adjusted.version,
      hes,
      token,
    );
    testFiles.push('supports/' + path.basename(added.pdf_path));
    const updated = await send(
      'files/supports/' + added.id + '?expected_version=' + added.version,
      supportForm(correctedHes),
      token,
    );
    testFiles.push('supports/' + path.basename(updated.url));
    assert.equal(updated.version, 2);
    const archive = require('../scripts/document-archive.cjs');
    const { refs } = await archive.inventory(db, storage);
    for (const key of testFiles) assert.ok(refs.includes(key));
    const archiveDir = path.join(saveDir, 'documents');
    mkdirSync(archiveDir, { recursive: true });
    const saved = await archive.capture(archiveDir, db, storage);
    const restored = await archive.restore(archiveDir, saved.id);
    for (const [i, text] of [originalHes, correctedHes].entries())
      assert.equal(
        readFileSync(path.join(restored, 'current', testFiles[2 + i]), 'utf8'),
        text,
      );
    console.log(
      'Restricted HES write, active and retired PDF inventory and byte-exact restore OK',
    );
    const body = Buffer.alloc(10 * 1024 * 1024 - 1, 32);
    body.write('%PDF-1.7');
    body.write('%%EOF', body.length - 5);
    const form = new FormData();
    form.append('number', 'OC1');
    form.append('date', '2026-01-01');
    form.append(
      'file',
      new Blob([body], { type: 'application/pdf' }),
      'test.pdf',
    );
    const order = await send('files/orders/' + project.id, form, token);
    const res = await fetch(new URL(order.pdf_path, base), {
      headers: { authorization: 'Bearer ' + token },
    });
    assert.equal(res.status, 200);
    assert.ok(Buffer.from(await res.arrayBuffer()).equals(body));
    const peak = Math.ceil(process.resourceUsage().maxRSS / 1024);
    console.log(
      'Restricted role, authenticated 10 MiB - 1 B round trip OK. CPU count',
      availableParallelism(),
      'Peak RSS MiB',
      peak,
    );
    assert.ok(peak < 512);
  } finally {
    // A long smoke run can expire the admin pool. Keep its reconnect out of the test role.
    delete process.env.PGOPTIONS;
    process.chdir(old);
    const files = source.isInitialized
      ? await source
          .query(
            "SELECT pdf_path FROM project_orders WHERE number <> 'OC 2025'",
          )
          .catch(() => [])
      : [];
    await app?.close();
    if (source.isInitialized) await source.destroy();
    if (dbCreated) await admin.query('DROP DATABASE ' + database);
    if (roleCreated) await admin.query('DROP ROLE ' + role);
    if (admin.isInitialized) await admin.destroy();
    const folder = path.join(root, 'static', 'uploads', 'orders');
    for (const key of testFiles)
      unlinkSync(path.join(root, 'static', 'uploads', key));
    for (const row of files) {
      const name = row.pdf_path.split('/').at(-1);
      if (/^[a-f0-9-]+\.pdf$/.test(name)) unlinkSync(path.join(folder, name));
    }
    for (const f of [file]) if (existsSync(f)) unlinkSync(f);
    for (const dir of [
      invoiceDir,
      folder,
      path.join(root, 'static', 'uploads', 'supports'),
      path.join(root, 'static', 'uploads', 'debts'),
      path.join(root, 'static', 'uploads'),
      path.join(root, 'static'),
      root,
    ]) {
      removeEmptyDirectory(dir);
    }
  }
}
run().catch((e) => {
  console.error(
    'Smoke failure',
    e.name,
    e.code,
    e.message,
    e.stack?.split('\n').find((line) => line.includes('smoke-local.cjs')),
  );
  process.exitCode = 1;
});

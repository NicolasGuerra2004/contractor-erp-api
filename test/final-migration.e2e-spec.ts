import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import source from '../src/config/typeorm.config';
import { FinalIntegrity1797340000000 } from '../src/database/migrations/1797340000000-FinalIntegrity';

it('migrates empty and populated databases and reports every incompatible historical ID before DDL', async () => {
  if (source.options.type !== 'postgres')
    throw new Error('PostgreSQL required');
  const database = 'erp_migration_' + randomUUID().replaceAll('-', '');
  const server = new DataSource({
    ...source.options,
    database: 'postgres',
    entities: [],
    migrations: [],
    installExtensions: false,
  });
  const db = new DataSource({ ...source.options, database });
  await server.initialize();
  let created = false;
  try {
    await server.query(`CREATE DATABASE "${database}"`);
    created = true;
    await db.initialize();
    expect((await db.runMigrations()).map((m) => m.name)).toContain(
      'FinalIntegrity1797340000000',
    );
    // Recreate the exact predecessor, independently of later migration counts.
    while (
      (
        await db.query('SELECT name FROM migrations ORDER BY id DESC LIMIT 1')
      )[0]?.name !== 'FinancialRecordVersions1797336000000'
    )
      await db.undoLastMigration();
    const [project] = await db.query(`WITH c AS (
      INSERT INTO clients (name,rut) VALUES ('Sample','12345678-5') RETURNING id)
      INSERT INTO projects(client_id,sheet,date,title) SELECT id,1,'2025-01-01','Sample' FROM c RETURNING id`);
    await db.query(`INSERT INTO debts(service_type,period,provider,account_number,amount,due_date,is_paid,paid_at)
      VALUES ('LUZ','2025-02','  Red   Sur ',NULL,100,'2025-02-01',true,'2025-02-02'),
      ('OTRO','2025-02',NULL,NULL,100,'2025-02-01',false,NULL),
      ('OTRO','2025-02',NULL,NULL,100,'2025-02-01',false,NULL)`);
    await db.query(
      `INSERT INTO invoices(project_id,issue_date,due_date,net_amount,iva_amount,total_amount)
      VALUES ($1,'2025-01-01','2025-02-01',100,19,119)`,
      [project.id],
    );
    await db.query(`INSERT INTO purchase_documents(document_type,document_number,purchase_date,net_amount,iva_amount,total_amount)
      VALUES ('RECEIPT','B1','2025-01-01',100,19,119)`);
    const snapshot = async () =>
      db.query(`SELECT 'debts' AS source, to_jsonb(d) - 'recurrence' AS data FROM debts d
      UNION ALL SELECT 'invoices', to_jsonb(i) - 'reference_text' - 'payment_method' FROM invoices i
      UNION ALL SELECT 'purchases', to_jsonb(p) FROM purchase_documents p ORDER BY 1,2`);
    await db.query(
      "UPDATE projects SET version=7,status='CANCELLED',general_expenses=8,utilities=4,pdf_path='existing.pdf' WHERE id=$1",
      [project.id],
    );
    const previous = await db.query(
      `INSERT INTO project_details(project_id,item_number,description,quantity,unit_price,total)
      VALUES ($1,2,'Work',1,10,10),($1,10,'Work',1,20,20) RETURNING id`,
      [project.id],
    );
    const before = await snapshot();
    const runner = db.createQueryRunner();
    await runner.startTransaction();
    try {
      const debts =
        await runner.query(`INSERT INTO debts(service_type,period,provider,account_number,amount,due_date,is_paid,paid_at)
        VALUES ('LUZ','2025-02','RED SUR',' ',100,'2025-02-01',true,NULL),
        ('AGUA','2025-03',NULL,NULL,1,'2025-03-01',false,'2025-03-01') RETURNING id`);
      const invoices = await runner.query(
        `INSERT INTO invoices(project_id,status,installment_number,issue_date,due_date,paid_at,
        credit_note_number,credit_note_date,net_amount,iva_amount,total_amount)
        VALUES ($1,'PAID',2,'2025-02-01','2025-03-01','2025-02-02',NULL,NULL,100,19,119),
        ($1,'CANCELLED',3,'2025-02-01','2025-03-01',NULL,17,'2025-03-01',100,19,119) RETURNING id`,
        [project.id],
      );
      const purchases =
        await runner.query(`INSERT INTO purchase_documents(document_number,supplier_rut,purchase_date,net_amount,iva_amount,total_amount)
        VALUES ('A',NULL,'2025-01-01',100,19,119),('B','12345678-4','2025-01-01',100,19,119) RETURNING id`);
      const lines = await runner.query(
        `INSERT INTO project_details(project_id,item_number,description,quantity,unit_price,total)
        VALUES ($1,1,'Rounding',0.29,50,14) RETURNING id`,
        [project.id],
      );
      const attempted = new FinalIntegrity1797340000000().up(runner);
      await expect(attempted).rejects.toThrow('Manual review');
      for (const row of [...debts, ...invoices, ...purchases, ...lines])
        await expect(attempted).rejects.toThrow(row.id);
      expect(
        await runner.query(
          "SELECT to_regclass('uq_debt_monthly_service') AS idx",
        ),
      ).toEqual([{ idx: null }]);
      expect(
        await runner.query('SELECT count(*)::int AS n FROM debts'),
      ).toEqual([{ n: 5 }]);
    } finally {
      await runner.rollbackTransaction();
      await runner.release();
    }
    await db.runMigrations();
    expect(await snapshot()).toEqual(before);
    expect(await db.query('SELECT payment_plan FROM projects')).toEqual([
      { payment_plan: null },
    ]);
    expect(await db.query('SELECT DISTINCT recurrence FROM debts')).toEqual([
      { recurrence: 'MONTHLY' },
    ]);
    expect(
      await db.query('SELECT id FROM project_details ORDER BY position'),
    ).toEqual(previous);
    expect(
      await db.query(
        'SELECT version,status,general_expenses,utilities,pdf_path FROM projects',
      ),
    ).toEqual([
      {
        version: 7,
        status: 'CANCELLED',
        general_expenses: 8,
        utilities: 4,
        pdf_path: 'existing.pdf',
      },
    ]);
    expect(await db.showMigrations()).toBe(false);
    const last = async () =>
      (
        await db.query('SELECT name FROM migrations ORDER BY id DESC LIMIT 1')
      )[0].name;
    expect(await last()).toBe('OperationRecovery1798100000000');
    await db.undoLastMigration();
    expect(await last()).toBe('CommercialDecisions1798000000000');
    await db.undoLastMigration();
    expect(await last()).toBe('RetiredDocuments1797400000000');
    await db.undoLastMigration();
    expect(await last()).toBe('AlertPreferences1797390000000');
    await db.undoLastMigration();
    expect(await last()).toBe('InvoiceWorkflow1797380000000');
    await db.query(
      `INSERT INTO invoices(project_id,issue_date,due_date,net_amount,iva_amount,total_amount)
      VALUES ($1,'2025-01-01','2025-02-01',100,19,119)`,
      [project.id],
    );
    await expect(db.undoLastMigration()).rejects.toThrow(
      'multiple active invoices',
    );
    expect(await db.query('SELECT count(*)::int AS n FROM invoices')).toEqual([
      { n: 2 },
    ]);
    await db.runMigrations();
    await expect(
      db.query(`INSERT INTO debts(service_type,period,provider,amount,due_date)
      VALUES ('LUZ','2025-02','RED SUR',500,'2025-02-01')`),
    ).rejects.toMatchObject({ driverError: { code: '23505' } });
  } finally {
    if (db.isInitialized) await db.destroy();
    if (created) await server.query(`DROP DATABASE "${database}"`);
    await server.destroy();
  }
}, 30000);

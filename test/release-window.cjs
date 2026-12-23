// Rehearse the actual maintenance window without reading deployment configuration.
const assert = require('node:assert/strict');
const { Client } = require('pg');
const { DataSource } = require('typeorm');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { withCluster } = require('./disposable.cjs');
const {
  previous,
  publishedMigrationFiles,
  applyReleaseMigration,
} = require('../dist/database/release-schema');
const { initial, late, totals, storage } = require('./release-fixture.cjs');
const release = require('../scripts/production.cjs');
const documents = require('../scripts/document-archive.cjs');
const rootDir = fs.mkdtempSync(
  path.join(documents.privateRoot(true), 'window-'),
);
const { sourceLogin: old, targetLogin: next } = release;
const secret = () => randomBytes(32).toString('hex');
const directory = path.join(__dirname, '../qa.local/release-tests');
fs.mkdirSync(directory, { recursive: true });
async function timed(label, fn) {
  const start = performance.now();
  try {
    return await fn();
  } finally {
    console.log(label, Math.round(performance.now() - start), 'ms');
  }
}
async function exercise(env, scenario) {
  const folder = fs.mkdtempSync(path.join(directory, scenario + '-'));
  const file = path.join(folder, 'original.dump');
  const params = {
    host: env.DB_HOST,
    port: +env.DB_PORT,
    database: env.DB_NAME,
    ssl: false,
  };
  const logins = {
    postgres: env.DB_PASSWORD,
    neondb_owner: secret(),
    neon_service: secret(),
    [old]: secret(),
    [next]: secret(),
  };
  env = {
    ...env,
    DB_API_USERNAME: old,
    DB_API_PASSWORD: logins[old],
    DB_API_NEXT_PASSWORD: logins[next],
  };
  const clients = [];
  async function connect(user = 'neondb_owner') {
    const client = new Client({ ...params, user, password: logins[user] });
    client.on('error', () => {});
    await client.connect();
    clients.push(client);
    return {
      query: async (...args) => (await client.query(...args)).rows,
      end: () => client.end(),
    };
  }
  async function session(user, fn) {
    const db = await connect(user);
    try {
      return await fn(db);
    } finally {
      await db.end();
    }
  }
  const source = () =>
    new DataSource({
      ...params,
      type: 'postgres',
      username: 'neondb_owner',
      password: logins.neondb_owner,
      installExtensions: false,
      migrationsRun: false,
      synchronize: false,
      migrations: publishedMigrationFiles,
    });
  const docs = (db) => release.checkDocuments(db, env, storage);
  const backup = (db, e, v, f, _local, evidence) =>
    timed('dump + restore ' + v, () =>
      release.backup(db, e, v, f, env.ERP_TEST_CONTAINER, evidence),
    );
  const io = {
    source,
    documents: docs,
    archive: (db, e, id) =>
      documents.archive(db, e, id, { root: rootDir, storage }),
    backup,
    connect: (_, limited, run) => session(limited ? old : 'neondb_owner', run),
    newAccess: () =>
      session(next, async (db) =>
        assert.equal(
          (await db.query('SELECT count(*)::int AS n FROM users'))[0].n,
          2,
        ),
      ),
  };
  const migrate = (adapters = io) =>
    session('neondb_owner', (db) =>
      release.migrationWindow(db, env, file, adapters),
    );
  const activate = (adapters = io) =>
    session('neondb_owner', (db) => release.activate(db, env, file, adapters));
  const denied = async (db) =>
    assert.rejects(db.query("UPDATE projects SET title='denied' WHERE false"), {
      code: '42501',
    });
  const ds = source();
  try {
    const root = await connect('postgres');
    await root.query(`CREATE EXTENSION "uuid-ossp";
 CREATE ROLE neondb_owner LOGIN CREATEROLE PASSWORD '${logins.neondb_owner}';
 GRANT pg_signal_backend TO neondb_owner;
 GRANT CREATE ON SCHEMA public TO neondb_owner`);
    const db = await connect();
    await db.query('CREATE ROLE erp_api NOLOGIN');
    await ds.initialize();
    const legacy = await new DataSource({
      ...ds.options,
      migrations: ds.migrations
        .filter((m) => previous.includes(m.constructor.name))
        .map((m) => m.constructor),
    }).initialize();
    try {
      await timed('original eleven', () =>
        legacy.runMigrations({ transaction: 'all' }),
      );
    } finally {
      await legacy.destroy();
    }
    await release.inspect(db, '0.2.4');
    await db.query(`CREATE ROLE ${old} LOGIN PASSWORD '${logins[old]}';
 GRANT erp_api TO ${old} WITH INHERIT TRUE, SET FALSE;
 GRANT SELECT,INSERT,UPDATE,DELETE ON users,projects,clients,debts,invoices,project_details,materials,purchase_documents TO erp_api;
 GRANT SELECT,INSERT ON project_orders TO erp_api`);
    await db.query(initial);
    await db.query(
      "UPDATE clients SET requires_order=true; UPDATE projects SET requires_order=false; INSERT INTO alert_preferences SELECT id,'previous','seen' FROM users",
    );
    const writer = await connect(old);
    const historic = async () =>
      (await db.query(release.historicSQL))[0].snapshot;
    const staged = await historic();
    await writer.query(late);
    const original = await historic();
    assert.equal(original.projects[0], staged.projects[0] + 1);
    assert.equal(original.invoices[0], staged.invoices[0] + 1);
    const amounts = await db.query(totals);
    assert.deepEqual(
      amounts.map((r) => [
        r.budget,
        r.vat,
        r.billed,
        r.paid,
        r.difference,
        r.receivable,
      ]),
      [
        [1190000, 152000, 952000, 595000, 238000, 357000],
        [119000, 19000, 118999, 118999, 1, 0],
        [928200, 148200, 928200, 0, 0, 928200],
      ],
    );
    if (scenario === 'complete') {
      // Start without any provider roles. Keep the simulated Neon service
      // present through the real origin, retirement, recovery and activation.
      const exclusive = () => release.assertExclusive(db, old);
      await exclusive();
      await root.query(`CREATE ROLE neon_service LOGIN PASSWORD '${logins.neon_service}';
        GRANT pg_write_all_data TO neon_service`);
      await assert.rejects(exclusive(), /Unexpected writer/);
      await root.query(`
        REVOKE pg_write_all_data FROM neon_service;
        CREATE ROLE neon_superuser NOLOGIN;
        GRANT pg_write_all_data TO neon_superuser;
        GRANT neon_superuser TO neondb_owner, neon_service`);
      await exclusive();
      await session('neon_service', async (service) => {
        const [rights] = await service.query(
          "SELECT has_table_privilege('public.projects','UPDATE') AS writable",
        );
        assert.ok(rights.writable);
        await assert.rejects(exclusive(), /Unexpected writer/);
      });
      await exclusive();
      for (const [change, undo] of [
        [
          'GRANT SELECT ON projects TO neon_service',
          'REVOKE SELECT ON projects FROM neon_service',
        ],
        [
          'GRANT UPDATE(title) ON projects TO neon_service',
          'REVOKE UPDATE(title) ON projects FROM neon_service',
        ],
        [
          'GRANT USAGE ON SEQUENCE public.migrations_id_seq TO neon_service',
          'REVOKE USAGE ON SEQUENCE public.migrations_id_seq FROM neon_service',
        ],
        [
          'GRANT erp_api TO neon_service WITH INHERIT FALSE, SET FALSE',
          'REVOKE erp_api FROM neon_service',
        ],
        ['GRANT neon_service TO erp_api', 'REVOKE neon_service FROM erp_api'],
        [
          'ALTER ROLE neon_service SUPERUSER',
          'ALTER ROLE neon_service NOSUPERUSER',
        ],
        ['ALTER ROLE neon_service NOLOGIN', 'ALTER ROLE neon_service LOGIN'],
        [
          'REVOKE pg_write_all_data FROM neon_superuser',
          'GRANT pg_write_all_data TO neon_superuser',
        ],
        [
          'REVOKE neon_superuser FROM neon_service; GRANT pg_write_all_data TO neon_service',
          'REVOKE pg_write_all_data FROM neon_service; GRANT neon_superuser TO neon_service',
        ],
        [
          'CREATE ROLE another_service LOGIN IN ROLE neon_superuser',
          'ALTER ROLE another_service NOLOGIN',
        ],
      ]) {
        await root.query(change);
        await assert.rejects(exclusive(), /Unexpected writer/, change);
        await root.query(undo);
        await exclusive();
      }
      console.log(
        'OK local and simulated Neon roles, sessions, grants and unexpected writers',
      );
      console.log(
        'Source counts',
        JSON.stringify(
          Object.fromEntries(
            Object.entries(original).map(([k, v]) => [k, v[0]]),
          ),
        ),
      );
      for (const sql of [
        'DELETE FROM migrations WHERE id=3',
        'UPDATE migrations SET timestamp=1 WHERE id=8',
        "UPDATE migrations SET name='Other' WHERE id=1",
        "INSERT INTO migrations(timestamp,name) VALUES (1798000000000,'CommercialDecisions1798000000000')",
        'ALTER TABLE clients ADD COLUMN other text',
        'DROP INDEX idx_invoice_installment',
      ]) {
        await db.query('BEGIN');
        try {
          await db.query(sql);
          await assert.rejects(release.inspect(db), /ledger|schema/);
        } finally {
          await db.query('ROLLBACK');
        }
      }
      await db.query(
        'CREATE ROLE third_writer LOGIN; GRANT UPDATE(title) ON projects TO third_writer',
      );
      await assert.rejects(
        release.assertExclusive(db, old),
        /Unexpected writer/,
      );
      await db.query(
        'REVOKE UPDATE(title) ON projects FROM third_writer; ALTER ROLE third_writer NOLOGIN',
      );
      const secondOwner = await connect();
      await secondOwner.query(
        "BEGIN; UPDATE clients SET name='Busy' WHERE name='B'",
      );
      await assert.rejects(
        release.assertExclusive(db, old),
        /Unexpected writer/,
      );
      await secondOwner.query('ROLLBACK');

      // The published writer must have no sequence access, including inherited grants.
      const origin = () => release.confirmOrigin(env, io.connect);
      const sequence = 'public.migrations_id_seq';
      const permissions = async (expected) => {
        for (const role of ['erp_api', old]) {
          const [row] = await db.query(
            `SELECT has_sequence_privilege($1::name,$2::text,'SELECT') AS readable,
                    has_sequence_privilege($1::name,$2::text,'USAGE') AS usable`,
            [role, sequence],
          );
          assert.deepEqual(row, { readable: expected, usable: expected });
        }
      };
      await origin();
      await db.query(
        'GRANT SELECT, USAGE ON SEQUENCE public.migrations_id_seq TO erp_api',
      );
      await permissions(true);
      await assert.rejects(
        release.checkPrivileges(writer, '0.2.4', old),
        /sequence permissions/,
      );
      await assert.rejects(origin(), /sequence permissions/);
      await assert.rejects(migrate(), /sequence permissions/);
      await permissions(true);
      assert.ok(!fs.existsSync(file));
      await db.query(
        'REVOKE SELECT, USAGE ON SEQUENCE public.migrations_id_seq FROM erp_api',
      );
      await permissions(false);
      await origin();
    }
    await writer.query(
      "BEGIN; UPDATE projects SET title='Uncommitted' WHERE sheet=42",
    );
    if (scenario === 'backup') {
      await assert.rejects(
        migrate({
          ...io,
          backup: async () => {
            fs.writeFileSync(file, 'partial', { flag: 'wx' });
            throw Error('dump interrupted');
          },
        }),
        /dump interrupted/,
      );
      await assert.rejects(migrate(), { code: 'ENOENT' });
      assert.equal(fs.readFileSync(file, 'utf8'), 'partial');
      await release.assertRetired(db, old);
      assert.deepEqual(await historic(), original);
      return;
    }
    if (scenario === 'migration') {
      // Interrupt after the new table exists but before the ledger insert.
      await root.query(`
   CREATE SCHEMA fault;
   CREATE FUNCTION fault.interrupt() RETURNS event_trigger LANGUAGE plpgsql AS $$
   BEGIN
    IF to_regclass('public.creation_receipts') IS NOT NULL
    THEN RAISE EXCEPTION 'migration interrupted'; END IF;
   END $$;
   CREATE EVENT TRIGGER interrupt ON ddl_command_end WHEN TAG IN ('CREATE TABLE') EXECUTE FUNCTION fault.interrupt()`);
      await assert.rejects(migrate(), /migration interrupted/);
      await release.inspect(db, '0.2.4');
      await release.assertRetired(db, old);
      assert.deepEqual(await historic(), original);
      await root.query('DROP EVENT TRIGGER interrupt');
      const backupBytes = fs.readFileSync(file);
      await migrate();
      await release.inspect(db, '0.2.5');
      assert.deepEqual(fs.readFileSync(file), backupBytes);
      assert.deepEqual(await historic(), original);
      assert.deepEqual(await applyReleaseMigration(ds), []);
      console.log('Interrupted migration rolled back and resumed once');
      return;
    }
    let documentChecks = 0;
    await timed('window through commit', () =>
      assert.rejects(
        migrate({
          ...io,
          documents: async (db) => {
            await docs(db);
            if (++documentChecks === 2) throw Error('after commit');
          },
        }),
        /after commit/,
      ),
    );
    await assert.rejects(writer.query('COMMIT'));
    const [sequenceAccess] = await db.query(
      `SELECT has_sequence_privilege('erp_api','public.migrations_id_seq','SELECT,USAGE,UPDATE') AS granted`,
    );
    assert.equal(sequenceAccess.granted, false);
    await assert.rejects(connect(old), { code: '28000' });
    const candidate = await connect(next);
    await denied(candidate);
    await assert.rejects(candidate.query('SELECT password FROM users'), {
      code: '42501',
    });
    await release.assertRetired(db, old);
    const originalDump = fs.readFileSync(file);
    const saved = await release.checkedDump(file, '0.2.4');
    assert.deepEqual(saved.historic, original);
    assert.deepEqual(await historic(), original);
    assert.deepEqual(await db.query(totals), amounts);
    const bad = path.join(folder, 'bad.dump');
    fs.copyFileSync(file + '.json', bad + '.json');
    fs.writeFileSync(bad, originalDump.subarray(0, 40));
    await assert.rejects(
      session('neondb_owner', (conn) =>
        release.migrationWindow(conn, env, bad, io),
      ),
      { code: 'ERR_ASSERTION' },
    );
    await assert.rejects(
      migrate({
        ...io,
        archive: () => {
          throw Error('Invalid document evidence');
        },
      }),
      /Invalid document evidence/,
    );
    await denied(candidate);
    await timed('verified replay', () => migrate());
    assert.deepEqual(await applyReleaseMigration(ds), []);
    assert.deepEqual(await db.query(totals), amounts);
    assert.deepEqual(fs.readFileSync(file), originalDump);
    await assert.rejects(backup(db, env, '0.2.5', file));
    await release.verifyLocked(db, env, file, io);
    await session('neon_service', async () => {
      await assert.rejects(activate(), /Unexpected writer/);
      await denied(candidate);
    });
    for (const [change, repair] of [
      [
        'GRANT UPDATE ON project_commercial_decisions TO erp_api',
        'REVOKE UPDATE ON project_commercial_decisions FROM erp_api',
      ],
      [
        'GRANT UPDATE(kind) ON project_supports TO erp_api',
        'REVOKE UPDATE(kind) ON project_supports FROM erp_api',
      ],
      [
        'GRANT DELETE ON creation_receipts TO erp_api',
        'REVOKE DELETE ON creation_receipts FROM erp_api',
      ],
      [
        'GRANT DELETE ON retired_documents TO erp_api',
        'REVOKE DELETE ON retired_documents FROM erp_api',
      ],
      [
        'GRANT UPDATE(object_url) ON retired_documents TO erp_api',
        'REVOKE UPDATE(object_url) ON retired_documents FROM erp_api',
      ],
      [
        'REVOKE UPDATE ON alert_preferences FROM erp_api',
        'GRANT UPDATE ON alert_preferences TO erp_api',
      ],
      [
        'GRANT DELETE ON alert_cycles TO erp_api',
        'REVOKE DELETE ON alert_cycles FROM erp_api',
      ],
      [
        'GRANT UPDATE(number) ON project_orders TO erp_api',
        'REVOKE UPDATE(number) ON project_orders FROM erp_api',
      ],
      [
        'GRANT USAGE ON SEQUENCE migrations_id_seq TO erp_api',
        'REVOKE USAGE ON SEQUENCE migrations_id_seq FROM erp_api',
      ],
      [
        'GRANT SELECT ON clients TO ' + next,
        'REVOKE SELECT ON clients FROM ' + next,
      ],
    ]) {
      await db.query(change);
      await assert.rejects(activate(), { code: 'ERR_ASSERTION' });
      await denied(candidate);
      await db.query(repair);
    }
    await assert.rejects(
      activate({
        ...io,
        newAccess: () => {
          throw Error('before reopen');
        },
      }),
      /before reopen/,
    );
    await denied(candidate);
    await release.verifyLocked(db, env, file, io);
    await assert.rejects(
      timed('enable writer', async () => {
        await activate();
        throw Error('after reopen');
      }),
      /after reopen/,
    );
    await assert.rejects(activate());
    await assert.rejects(migrate());
    await release.assertRetired(db, old);
    await release.assertExclusive(db, next);
    await release.checkPrivileges(candidate, '0.2.5', next);
    await assert.rejects(connect(old), { code: '28000' });
    await assert.rejects(
      candidate.query("SELECT nextval('migrations_id_seq')"),
      { code: '42501' },
    );
    await candidate.query(`INSERT INTO invoices(project_id,sii_number,installment_number,issue_date,due_date,net_amount,iva_amount,total_amount)
 SELECT p.id,n,1,'2026-04-01','2026-05-01',10000,1900,11900 FROM projects p CROSS JOIN (VALUES(76),(77)) v(n) WHERE p.sheet=42;
 INSERT INTO alert_preferences SELECT id,'synthetic','seen' FROM users;
 INSERT INTO retired_documents(folder,source_id,object_url,retired_by) SELECT 'projects',p.id,'/api/v1/files/projects/retired.pdf',u.id FROM projects p CROSS JOIN users u LIMIT 1`);
    await assert.rejects(docs(db));
    await assert.rejects(io.archive(db, env), /Missing referenced documents/);
    const withRetired = {
      ...storage,
      async *list(folder) {
        yield* storage.list(folder);
        if (folder === 'projects') yield { name: 'retired.pdf', size: 8 };
      },
    };
    await release.checkDocuments(db, env, withRetired);
    await candidate.query(`INSERT INTO project_commercial_decisions
      (project_id,project_version,action,original_total,previous_total,final_total,invoiced_total,billing_revision,reason,agreement_type,confirmed,actor_id)
      SELECT p.id,p.version+1,'DISCOUNT',1190000,1190000,1100000,952000,'test','Synthetic agreement','VERBAL',true,u.id
      FROM projects p CROSS JOIN users u WHERE p.title='Base' LIMIT 1;
      UPDATE projects SET agreed_total=1100000,commercial_action='DISCOUNT',version=version+1 WHERE title='Base';
      INSERT INTO creation_receipts(actor_id,operation,key_hash,content_hash,record_id)
      SELECT u.id,'projects',repeat('a',64),repeat('b',64),p.id FROM users u CROSS JOIN projects p LIMIT 1;
      INSERT INTO project_supports(project_id,kind,pdf_path,actor_id)
      SELECT p.id,'HES','/api/v1/files/supports/test.pdf',u.id FROM projects p CROSS JOIN users u LIMIT 1`);
    const rescue = path.join(folder, 'rescue.dump');
    await backup(db, env, '0.2.5', rescue);
    const after = await release.checkedDump(rescue, '0.2.5');
    assert.equal(after.snapshot.invoices[0], original.invoices[0] + 2);
    assert.equal(
      after.snapshot.alert_preferences[0],
      original.alert_preferences[0] + 2,
    );
    await assert.rejects(release.rollback(ds, file, rescue));
    assert.equal(after.snapshot.retired_documents[0], 2);

    for (const table of [
      'project_commercial_decisions',
      'creation_receipts',
      'project_supports',
    ])
      assert.equal(after.snapshot[table][0], 1);
    await assert.rejects(ds.undoLastMigration(), /Preserve recovery receipts/);
    const runner = ds.createQueryRunner();
    await runner.startTransaction();
    try {
      const { MigrationExecutor } = require('typeorm');
      const executor = new MigrationExecutor(ds, runner);
      await runner.query(
        'DELETE FROM project_supports; DELETE FROM creation_receipts',
      );
      await executor.undoLastMigration();
      await runner.query('SAVEPOINT agreements');
      await assert.rejects(
        executor.undoLastMigration(),
        /Preserve commercial decisions/,
      );
      await runner.query('ROLLBACK TO SAVEPOINT agreements');
      await runner.query(
        'DELETE FROM project_commercial_decisions; UPDATE projects SET agreed_total=NULL, commercial_action=NULL',
      );
      await executor.undoLastMigration();
      await runner.query('SAVEPOINT history');
      await assert.rejects(
        executor.undoLastMigration(),
        /document recovery history/,
      );
      await runner.query('ROLLBACK TO SAVEPOINT history');
      await runner.query('DELETE FROM retired_documents');
      await executor.undoLastMigration();
      await runner.query('SAVEPOINT historical');
      await assert.rejects(
        executor.undoLastMigration(),
        /personal alert preferences/,
      );
      await runner.query('ROLLBACK TO SAVEPOINT historical');
      await runner.query('DELETE FROM alert_preferences');
      await executor.undoLastMigration();
      await assert.rejects(
        executor.undoLastMigration(),
        /multiple active invoices/,
      );
    } finally {
      await runner.rollbackTransaction();
      await runner.release();
    }
    await release.verify(db, after);
    await release.inspect(db, '0.2.5');
    assert.deepEqual(fs.readFileSync(file), originalDump);
    console.log('Verified balances', JSON.stringify(amounts));
    console.log('Backups SHA256', saved.sha256, after.sha256);
    console.log('Historical hashes', JSON.stringify(original));
  } finally {
    if (ds.isInitialized) await ds.destroy();
    await Promise.allSettled(clients.map((c) => c.end()));
  }
}
(async () => {
  const major = Number(process.argv[2] ?? 16);
  for (const scenario of ['complete', 'backup', 'migration'])
    await timed(scenario, () =>
      withCluster((env) => exercise(env, scenario), major),
    );
})().catch((e) => {
  console.error(
    e.name,
    e.code,
    e.message.split('\n')[0],
    e.stack
      ?.split('\n')
      .filter((l) => l.includes('at ') && !l.includes('node_modules'))
      .join('\n'),
  );
  process.exitCode = 1;
});

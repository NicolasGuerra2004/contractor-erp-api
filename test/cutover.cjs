// Run inside the network namespace of a disposable PostgreSQL 16 cluster.
const assert = require('node:assert/strict');
const { Client } = require('pg');
const {
  sourceLogin,
  preflightPermissions,
  checkPrivileges,
  verify,
  historicSQL,
  dumpSQL,
  releaseLogin,
  prepareLogin,
  retireWriter,
  enableNewWriter,
  checkReader,
  assertRetired,
} = require('../scripts/production.cjs');

const connections = [];
async function connect(user, password) {
  const client = new Client({
    user,
    password,
    database: 'postgres',
    host: '127.0.0.1',
    port: 5432,
    ssl: false,
  });
  client.on('error', () => {});
  await client.connect();
  connections.push(client);
  return { query: async (...args) => (await client.query(...args)).rows };
}

async function test() {
  assert.equal(process.env.ERP_DISPOSABLE_CLUSTER, '1');
  const admin = await connect('postgres');
  const [server] = await admin.query('SHOW server_version');
  console.log('PostgreSQL', server.server_version);
  await admin.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
    CREATE ROLE neon_superuser NOLOGIN;
    GRANT pg_signal_backend TO neon_superuser;
    CREATE ROLE neondb_owner LOGIN NOSUPERUSER CREATEROLE INHERIT;
    GRANT neon_superuser TO neondb_owner;
    GRANT CREATE ON SCHEMA public TO neondb_owner`);
  const owner = await connect('neondb_owner');
  const { DataSource } = require('typeorm');
  const {
    previous,
    publishedMigrationFiles,
    applyReleaseMigration,
  } = require('../dist/database/release-schema');
  const options = {
    type: 'postgres',
    host: '127.0.0.1',
    database: 'postgres',
    username: 'neondb_owner',
    synchronize: false,
    migrationsRun: false,
    installExtensions: false,
  };
  const source = await new DataSource({
    ...options,
    migrations: publishedMigrationFiles ?? [
      '/app/dist/database/migrations/*.js',
    ],
  }).initialize();
  const legacy = await new DataSource({
    ...options,
    migrations: source.migrations
      .filter((m) => previous.includes(m.constructor.name))
      .map((m) => m.constructor),
  }).initialize();
  try {
    await legacy.runMigrations();
  } finally {
    await legacy.destroy();
  }
  assert.equal(sourceLogin, 'erp_api_v0_2_4');
  const { randomBytes } = require('node:crypto');
  const oldSecret = randomBytes(32).toString('base64url');
  await owner.query(`CREATE ROLE erp_api NOLOGIN;
    CREATE ROLE ${sourceLogin} LOGIN PASSWORD '${oldSecret}';
    GRANT erp_api TO ${sourceLogin} WITH INHERIT TRUE, SET FALSE;
    INSERT INTO users(email,password,full_name) VALUES('lab@example.invalid','disabled','Test');
    INSERT INTO clients(name,rut) VALUES ('Test','11111111-1');
    GRANT SELECT,INSERT,UPDATE,DELETE ON users,projects,clients,debts,invoices,project_details,materials,purchase_documents TO erp_api;
    GRANT SELECT,INSERT,UPDATE ON project_closure_adjustments TO erp_api;
    GRANT SELECT,INSERT,UPDATE ON change_revisions,alert_cycles TO erp_api;
    GRANT SELECT,INSERT,UPDATE,DELETE ON alert_preferences TO erp_api;
    GRANT SELECT,INSERT(folder,source_id,object_url,retired_by),UPDATE(restored_at,restored_by) ON retired_documents TO erp_api;
    GRANT SELECT,INSERT ON project_orders TO erp_api`);
  const insert = (db, sheet) =>
    db.query(
      `INSERT INTO projects(client_id,sheet,date,title,status,total_cost,general_expenses,utilities,total_net)
      SELECT id,$1,'2025-01-01','Test','COMPLETED',80,15,5,100 FROM clients`,
      [sheet],
    );
  const before = {
    version: '0.2.4',
    historic: (await owner.query(historicSQL))[0].snapshot,
  };
  const old = await connect(sourceLogin, oldSecret);
  await checkPrivileges(old, '0.2.4', sourceLogin);
  const version = require('../package.json').version;
  const name = releaseLogin(version);
  const secret = randomBytes(32).toString('base64url');
  assert.throws(() => releaseLogin('0.invalid'));
  await assert.rejects(prepareLogin(owner, name, 'short'));
  await admin.query("SET log_statement = 'all'");
  await assert.rejects(
    prepareLogin(admin, name, secret),
    /Unsafe SQL parameter logging/,
  );
  await admin.query('RESET log_statement');
  const [absent] = await owner.query('SELECT to_regrole($1) IS NULL AS ok', [
    name,
  ]);
  assert.ok(absent.ok);
  await prepareLogin(owner, name, secret);
  await prepareLogin(owner, name, secret);
  await assert.rejects(connect(name, 'invalid'), { code: '28P01' });
  const next = await connect(name, secret);
  await admin.query('REVOKE pg_signal_backend FROM neon_superuser');
  await assert.rejects(preflightPermissions(owner, sourceLogin));
  await admin.query('GRANT pg_signal_backend TO neon_superuser');
  await admin.query('ALTER ROLE neondb_owner NOCREATEROLE');
  await assert.rejects(preflightPermissions(owner, sourceLogin), {
    code: '42501',
  });
  await admin.query('ALTER ROLE neondb_owner CREATEROLE');
  await owner.query('GRANT INSERT ON projects TO ' + name);
  await assert.rejects(preflightPermissions(owner, sourceLogin));
  await owner.query('REVOKE INSERT ON projects FROM ' + name);
  await preflightPermissions(owner, sourceLogin);
  await checkReader(owner);
  await old.query('BEGIN');
  await insert(old, 1);
  await retireWriter(owner, sourceLogin);
  await assert.rejects(old.query('COMMIT'));
  await assert.rejects(connect(sourceLogin, oldSecret), { code: '28000' });
  try {
    await applyReleaseMigration(source);
  } finally {
    await source.destroy();
  }
  await verify(owner, before);
  await assert.rejects(connect(sourceLogin, oldSecret), { code: '28000' });
  const { AuthService } = require('../dist/auth/auth.service');
  const { User } = require('../dist/auth/entities/user.entity');
  const startup = await new DataSource({
    ...options,
    username: name,
    password: secret,
    entities: [User],
  }).initialize();
  try {
    const auth = new AuthService(
      startup.getRepository(User),
      null,
      {
        get: (key) => (key === 'NODE_ENV' ? 'production' : undefined),
      },
      startup,
    );
    await auth.onModuleInit();
    await owner.query(
      'CREATE TEMP TABLE saved_users AS TABLE users; DELETE FROM users',
    );
    await assert.rejects(auth.onModuleInit(), /alta inicial autorizada/);
    await owner.query('INSERT INTO users SELECT * FROM saved_users');
  } finally {
    await startup.destroy();
  }
  await assert.rejects(next.query('SELECT password FROM users'), {
    code: '42501',
  });
  const denied = () =>
    assert.rejects(insert(next, 2), {
      code: '42501',
    });
  await denied();
  await assert.rejects(
    enableNewWriter(
      owner,
      async () => {
        throw Error('check failed');
      },
      sourceLogin,
    ),
    /check failed/,
  );
  await assertRetired(owner, sourceLogin);
  await denied();
  await assert.rejects(
    enableNewWriter(
      owner,
      async () => {
        await owner.query('REVOKE UPDATE ON projects FROM erp_api');
      },
      sourceLogin,
    ),
  );
  await denied();
  await enableNewWriter(
    owner,
    async () => {
      await denied();
    },
    sourceLogin,
  );
  await assert.rejects(connect(sourceLogin, oldSecret), { code: '28000' });
  await checkPrivileges(next, '0.2.5', name);
  await insert(next, 3);
  assert.deepEqual(await owner.query('SELECT sheet FROM projects'), [
    { sheet: 3 },
  ]);
  await assertRetired(owner, sourceLogin);
  console.log(
    'OK 0.2.4 -> ' +
      version +
      '. SCRAM, maintenance permissions, rollback, read-only startup, exclusive writer.',
  );
  const [major, minor, patch] = version.split('.');
  const future = major + '.' + minor + '.' + (Number(patch) + 1);
  const nextName = releaseLogin(future);
  const sameSchema = {
    version: '0.2.5',
    snapshot: (await owner.query(dumpSQL))[0].snapshot,
  };
  const nextSecret = randomBytes(32).toString('base64url');
  await assert.rejects(prepareLogin(owner, name, secret));
  await prepareLogin(owner, nextName, nextSecret);
  const candidate = await connect(nextName, nextSecret);
  await assert.rejects(preflightPermissions(owner, 'erp_api', nextName));
  await preflightPermissions(owner, name, nextName);
  await next.query('BEGIN');
  await insert(next, 4);
  await retireWriter(owner, name);
  await assert.rejects(next.query('COMMIT'));
  const blocked = () => assert.rejects(insert(candidate, 5), { code: '42501' });
  await blocked();
  await assert.rejects(
    enableNewWriter(
      owner,
      async () => {
        throw Error('failed probe');
      },
      name,
      nextName,
    ),
    /failed probe/,
  );
  await blocked();
  await enableNewWriter(
    owner,
    async () => {
      await verify(owner, sameSchema);
      await blocked();
    },
    name,
    nextName,
  );
  await assert.rejects(connect(name, secret), { code: '28000' });
  await assert.rejects(connect(sourceLogin, oldSecret), { code: '28000' });
  await checkPrivileges(candidate, '0.2.5', nextName);
  await insert(candidate, 6);
  assert.deepEqual(
    await owner.query('SELECT sheet FROM projects ORDER BY sheet'),
    [{ sheet: 3 }, { sheet: 6 }],
  );
  await assertRetired(owner, name);
  console.log(
    'OK ' +
      version +
      ' -> ' +
      future +
      '. Same schema, automatic login, both older logins blocked.',
  );
}
test()
  .finally(() => Promise.allSettled(connections.map((c) => c.end())))
  .catch((e) => {
    console.error(
      'Cutover test failed',
      e.name,
      e.code,
      e.stack
        ?.split('\n')
        .find((line) => line.includes('at ') && line.includes('cutover.cjs')),
    );
    process.exitCode = 1;
  });

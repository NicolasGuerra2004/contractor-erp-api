// Migration retains the write lock. Activation enables only the new login.
// Keep credentials out of command arguments, configuration output and logs.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { Client } = require('pg');
const { parse } = require('dotenv');

const {
  sourceVersion,
  targetVersion,
  pending,
  checkReleaseFiles,
  applyReleaseMigration,
} = require('../dist/database/release-schema');
const {
  tables,
  versions,
  snapshotSQL,
  dumpSQL,
  historicSQL,
  previousSQL,
  inspect,
  verify,
} = require('./release-data.cjs');
const {
  assertExclusive,
  checkPrivileges,
  checkOutgoing,
} = require('./release-access.cjs');
const { archive, documentReferences } = require('./document-archive.cjs');
const config = require('../release.config.json');
// Package versions advance even when the database catalog stays unchanged.
const apiVersion = require('../package.json').version;
const previousApi = config.previousApiVersion ?? config.previousVersion;
const originSchema =
  previousApi === sourceVersion ? sourceVersion : targetVersion;
const frontendOnly = apiVersion !== config.targetVersion;
if (frontendOnly) assert.equal(previousApi, apiVersion);
if (config.targetVersion === targetVersion || previousApi === sourceVersion) {
  assert.equal(previousApi, sourceVersion);
  assert.equal(apiVersion, targetVersion);
  assert.equal(config.targetVersion, targetVersion);
}
async function hashFile(file) {
  const h = createHash('sha256');
  for await (const b of fs.createReadStream(file)) h.update(b);
  return h.digest('hex');
}

function docker(args, options = {}) {
  const result = spawnSync('docker', args, {
    windowsHide: true,
    timeout: 900000,
    ...options,
  });
  if (result.status !== 0) throw Error('Docker ' + args[0] + ' failed');
  return result.stdout?.toString().trim();
}

async function backup(
  db,
  env,
  version,
  file,
  local = undefined,
  documents = undefined,
) {
  await inspect(db, version);
  assert.match(file, /\.dump$/i);
  assert.ok(!fs.existsSync(file + '.json'));
  const query = snapshotSQL(version, true);
  await db.query("SET TIME ZONE 'UTC'");
  const [{ snapshot }] = await db.query(query);
  const [{ snapshot: historic }] = await db.query(historicSQL);
  const [{ major }] = await db.query(
    "SELECT current_setting('server_version_num')::int / 10000 AS major",
  );
  assert.ok(major >= 15 && major <= 18);
  const image = 'postgres:' + major + '-alpine';
  const handle = fs.openSync(file, 'wx', 0o600);
  try {
    if (local) {
      assert.match(local, /^[a-f0-9]{64}$/);
      assert.match(env.DB_NAME, /^erp_(?:smoke|trial)_[a-f0-9]+$/);
      assert.equal(env.DB_HOST, '127.0.0.1');
      assert.equal(docker(['inspect', '--format', '{{.Id}}', local]), local);
      assert.equal(
        docker(['port', local, '5432/tcp']),
        '127.0.0.1:' + env.DB_PORT,
      );
      docker(
        [
          'exec',
          local,
          'sh',
          '-ec',
          'exec pg_dump -U postgres -Fc ' + env.DB_NAME,
        ],
        { stdio: ['ignore', handle, 'pipe'] },
      );
    } else {
      const values = [
        env.DB_HOST,
        env.DB_PORT || '5432',
        env.DB_NAME,
        env.DB_USERNAME,
        env.DB_PASSWORD,
      ];
      assert.ok(values.every((v) => v && !/[\r\n]/.test(v)));
      const inputs = ['PGHOST', 'PGPORT', 'PGDATABASE', 'PGUSER', 'PGPASSWORD']
        .map((v) => 'IFS= read -r ' + v + '; export ' + v)
        .join('; ');
      docker(
        [
          'run',
          '--pull=never',
          '--rm',
          '-i',
          '--entrypoint',
          'sh',
          image,
          '-ec',
          inputs +
            '; export PGSSLMODE=verify-full PGSSLROOTCERT=/etc/ssl/certs/ca-certificates.crt PGCONNECT_TIMEOUT=15; exec pg_dump -w -Fc --lock-wait-timeout=15s',
        ],
        { input: values.join('\n') + '\n', stdio: ['pipe', handle, 'pipe'] },
      );
    }
  } finally {
    fs.closeSync(handle);
  }
  const sha256 = await hashFile(file);
  const input = fs.openSync(file, 'r');
  try {
    // Restore in RAM without a network, published ports or production mounts.
    const restore = `
      export PGDATA=/tmp/check PGHOST=/tmp PGDATABASE=postgres PGTZ=UTC LC_ALL=C
      initdb --no-locale -E UTF8 -A trust >/dev/null
      pg_ctl -l /tmp/restore.log -o "-c listen_addresses='' -k /tmp" -w start >/dev/null
      pg_restore --exit-on-error --no-owner --no-acl -d postgres
      psql -XAtq -v ON_ERROR_STOP=1 -c "${query}"
      pg_ctl -m fast -w stop >/dev/null`;
    const restored = docker(
      [
        'run',
        '--rm',
        '--pull=never',
        '--network',
        'none',
        '--user',
        'postgres',
        '--tmpfs',
        '/tmp:rw,mode=1777',
        '-i',
        '--entrypoint',
        'sh',
        image,
        '-ec',
        restore,
      ],
      { stdio: [input, 'pipe', 'pipe'] },
    );
    assert.deepEqual(JSON.parse(restored), snapshot);
  } finally {
    fs.closeSync(input);
  }
  assert.equal(await hashFile(file), sha256);
  fs.writeFileSync(
    file + '.json',
    JSON.stringify({
      sha256,
      documents,
      historic,
      snapshot,
      major,
      version,
      migrations: versions.find((item) => item.version === version).migrations,
    }) + '\n',
    { flag: 'wx', mode: 0o600 },
  );
  console.log('Respaldo restaurado y comprobado por tabla. PostgreSQL', major);
}

async function checkDocuments(db, env, mockStorage) {
  const refs = await documentReferences(db);
  const storage =
    mockStorage ??
    require('../dist/files/b2-storage').createDocumentStorage({
      ...env,
      NODE_ENV: 'production',
    });
  const objects = new Set();
  try {
    await storage.onModuleInit();
    for (const folder of [
      'projects',
      'invoices',
      'purchases',
      'debts',
      'orders',
    ]) {
      for await (const { name, size } of storage.list(folder)) {
        if (size > 0 && /^[\w.-]+$/.test(name))
          objects.add('/api/v1/files/' + folder + '/' + name);
      }
    }
  } finally {
    storage.onModuleDestroy();
  }
  const missing = refs.filter(
    (r) =>
      !r.url.startsWith('/api/v1/files/' + r.folder + '/') ||
      !objects.has(r.url),
  );
  console.log(
    'Referencias',
    refs.length,
    'ausentes, vacías o inválidas',
    missing.length,
  );
  assert.equal(missing.length, 0);
}

async function withDb(env, limited, run, next = false) {
  const client = new Client({
    host: env.DB_HOST,
    port: Number(env.DB_PORT || 5432),
    database: env.DB_NAME,
    user: next ? targetLogin : limited ? env.DB_API_USERNAME : env.DB_USERNAME,
    password: next
      ? env.DB_API_NEXT_PASSWORD
      : limited
        ? env.DB_API_PASSWORD
        : env.DB_PASSWORD,
    ssl: { rejectUnauthorized: true },
    connectionTimeoutMillis: 15000,
    application_name: 'erp-release-check',
  });
  try {
    await client.connect();
    return await run({
      query: async (...args) => (await client.query(...args)).rows,
    });
  } finally {
    await client.end();
  }
}

async function checkedDump(file, version) {
  const data = JSON.parse(fs.readFileSync(file + '.json', 'utf8'));
  assert.equal(data.version, version);
  assert.deepEqual(
    data.migrations,
    versions.find((item) => item.version === version).migrations,
  );
  assert.equal(await hashFile(file), data.sha256);
  return data;
}

// Use the same transaction for the final comparison, TypeORM down and ledger check.
async function rollback(source, file, rescue) {
  const { MigrationExecutor } = require('typeorm');
  assert.equal(originSchema, sourceVersion, 'No schema transition to reverse');
  const before = await checkedDump(file, sourceVersion);
  const after = await checkedDump(rescue, targetVersion);
  const runner = source.createQueryRunner();
  await runner.connect();
  try {
    await runner.startTransaction();
    await runner.query("SET LOCAL TIME ZONE 'UTC'");
    await runner.query("SET LOCAL lock_timeout='15s'");
    await runner.query(
      'LOCK TABLE ' +
        [...tables, 'migrations'].map((t) => 'public.' + t).join(',') +
        ' IN ACCESS EXCLUSIVE MODE',
    );
    await inspect(runner, targetVersion);
    await verify(runner, before);
    assert.deepEqual((await runner.query(dumpSQL))[0].snapshot, after.snapshot);
    const executor = new MigrationExecutor(source, runner);
    for (let i = pending.length; i > 0; i--) await executor.undoLastMigration();
    await inspect(runner, sourceVersion);
    assert.deepEqual(
      (await runner.query(historicSQL))[0].snapshot,
      before.historic,
    );
    await runner.commitTransaction();
  } catch (err) {
    if (runner.isTransactionActive) await runner.rollbackTransaction();
    throw err;
  } finally {
    await runner.release();
  }
}

async function suspendWriter(db, role) {
  if (!loginPattern.test(role))
    assert.match(role, /^(?:erp_api|erp_test_[a-f0-9]{32})$/);
  await db.query('ALTER ROLE ' + role + ' NOLOGIN');
  await db.query(
    'SELECT pg_terminate_backend(pid,10000) FROM pg_stat_activity WHERE usename=$1 AND datname=current_database()',
    [role],
  );
  const assertBlocked = async () => {
    const [state] = await db.query(
      `SELECT NOT rolcanlogin AND NOT EXISTS(
      SELECT 1 FROM pg_stat_activity WHERE usename=$1
    ) AS blocked FROM pg_roles WHERE rolname=$1`,
      [role],
    );
    assert.equal(state.blocked, true);
  };
  await assertBlocked();
  return assertBlocked;
}

// erp_api becomes a NOLOGIN permission group after the first cutover.
// Never reuse a login from a previous backend revision.
function releaseLogin(version) {
  assert.match(version, /^\d{1,8}\.\d{1,8}\.\d{1,8}$/);
  return 'erp_api_v' + version.replaceAll('.', '_');
}
const targetLogin = releaseLogin(apiVersion);
const sourceLogin = releaseLogin(previousApi);
const loginPattern = /^erp_api_v\d{1,8}_\d{1,8}_\d{1,8}$/;

function grantWriter(login) {
  assert.match(login, loginPattern);
  return 'GRANT erp_api TO ' + login + ' WITH INHERIT TRUE, SET FALSE';
}

async function prepareLogin(db, login, password) {
  assert.match(login, loginPattern);
  const [existing] = await db.query(
    'SELECT rolcanlogin FROM pg_roles WHERE rolname=$1',
    [login],
  );
  if (existing) {
    // Only a read-only candidate from an interrupted run is admissible.
    await checkReader(db, login);
    return;
  }
  assert.ok(
    typeof password === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(password),
  );
  await db.query('BEGIN');
  try {
    // Neon requires the original secret at creation. Bind it over TLS, never
    // interpolate it into a client statement or print server error details.
    await db.query("SET LOCAL password_encryption = 'scram-sha-256'");
    await db.query('SET LOCAL log_parameter_max_length_on_error = 0');
    const [logging] = await db.query(`SELECT
      current_setting('log_parameter_max_length') = '0' OR (
        current_setting('log_statement') = 'none'
        AND current_setting('log_min_duration_statement') = '-1'
        AND current_setting('log_min_duration_sample') = '-1'
        AND current_setting('log_transaction_sample_rate')::numeric = 0
      ) AS safe`);
    assert.ok(logging.safe, 'Unsafe SQL parameter logging');
    await db.query(`CREATE FUNCTION pg_temp.erp_create_login(name text, secret text)
      RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $body$
      BEGIN
        EXECUTE format('CREATE ROLE %I LOGIN PASSWORD %L', name, secret);
      EXCEPTION WHEN OTHERS THEN
        RAISE EXCEPTION 'Cannot create API login' USING ERRCODE = SQLSTATE;
      END
      $body$`);
    await db.query('SELECT pg_temp.erp_create_login($1, $2)', [
      login,
      password,
    ]);
    await db.query('DROP FUNCTION pg_temp.erp_create_login(text, text)');
    await db.query('GRANT USAGE ON SCHEMA public TO ' + login);
    await db.query('GRANT SELECT (id) ON public.users TO ' + login);
    await checkReader(db, login);
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}

async function retireWriter(db, role) {
  if (role !== 'erp_api') assert.match(role, loginPattern);
  const blocked = await suspendWriter(db, role);
  if (role !== 'erp_api') {
    await db.query('REVOKE erp_api FROM ' + role);
  }
  await assertRetired(db, role);
  await assertExclusive(db, 'erp_api');
  return blocked;
}

async function checkReader(db, login = targetLogin) {
  const [row] = await db.query(
    `
    SELECT rolcanlogin AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
      AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid)
      AND has_column_privilege(r.oid,'public.users','id','SELECT')
      AND NOT EXISTS(SELECT FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid
  WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p','v','f')
    AND a.attnum>0 AND NOT a.attisdropped AND NOT(c.relname='users' AND a.attname='id')
    AND has_column_privilege(r.oid,c.oid,a.attnum,'SELECT'))
 AND NOT EXISTS(SELECT FROM pg_class s WHERE s.relnamespace='public'::regnamespace
 AND CASE WHEN s.relkind='S' THEN has_sequence_privilege(r.oid,s.oid,'SELECT,USAGE,UPDATE') ELSE false END)
      AND NOT has_schema_privilege(r.oid,'public','CREATE')
      AND NOT EXISTS (
        SELECT FROM pg_class c WHERE c.relnamespace='public'::regnamespace
          AND c.relkind IN ('r','p','v','f')
          AND (has_table_privilege(r.oid,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
            OR has_any_column_privilege(r.oid,c.oid,'INSERT,UPDATE,REFERENCES'))
      ) AND EXISTS (SELECT FROM public.users) AS ready
    FROM pg_roles r WHERE rolname=$1`,
    [login],
  );
  assert.equal(
    row?.ready,
    true,
    'Se requiere un usuario nuevo de solo lectura para el arranque',
  );
}

async function preflightPermissions(db, old = 'erp_api', login = targetLogin) {
  if (old !== 'erp_api') assert.match(old, loginPattern);
  assert.notEqual(login, old);
  await checkReader(db, login);
  await assertExclusive(db, old);
  const [row] = await db.query(
    `SELECT current_user='neondb_owner'
    AND pg_has_role(current_user,'pg_signal_backend','USAGE')
    AND NOT rolsuper AND NOT rolcreaterole
    AND pg_has_role(oid,to_regrole('neon_superuser'),'MEMBER') IS NOT TRUE AS ok
    FROM pg_roles WHERE rolname=$1`,
    [old],
  );
  assert.equal(row?.ok, true);
  // Exercise the actual grants without making them visible to other sessions.
  await db.query('BEGIN');
  try {
    await db.query('ALTER ROLE ' + old + ' NOLOGIN');
    // Check both the current login and the permission group before the outage.
    if (old !== 'erp_api') await db.query('REVOKE erp_api FROM ' + old);
    await db.query(grantWriter(login));
  } finally {
    await db.query('ROLLBACK');
  }
}

async function assertRetired(db, old = 'erp_api') {
  const [state] = await db.query(
    `SELECT NOT rolcanlogin AND NOT EXISTS (
    SELECT FROM pg_stat_activity WHERE usename IN ($1,'erp_api')
  ) AND NOT (SELECT rolcanlogin FROM pg_roles WHERE rolname='erp_api')
    AND ($1='erp_api' OR (NOT pg_has_role(oid,'erp_api','USAGE') AND NOT pg_has_role(oid,'erp_api','SET'))) AS blocked FROM pg_roles WHERE rolname=$1`,
    [old],
  );
  assert.equal(state?.blocked, true);
}

async function enableNewWriter(
  db,
  verifyReady,
  old = 'erp_api',
  login = targetLogin,
) {
  await db.query('BEGIN');
  try {
    await assertRetired(db, old);
    await assertExclusive(db, login);
    await checkReader(db, login);
    await verifyReady();
    await db.query(grantWriter(login));
    const [row] = await db.query(
      `SELECT pg_has_role($1::name,'erp_api','USAGE')
      AND NOT pg_has_role($1::name,'erp_api','SET')
      AND has_table_privilege($1::name,'public.project_closure_adjustments','INSERT')
      AND has_table_privilege($1::name,'public.projects','UPDATE') AS ok`,
      [login],
    );
    assert.equal(row.ok, true);
    await checkPrivileges(db, targetVersion, login, true);
    await assertExclusive(db, login);
    await assertRetired(db, old);
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}

async function checkNewConnection(env) {
  assert.ok(
    env.DB_API_NEXT_PASSWORD &&
      env.DB_API_NEXT_PASSWORD !== env.DB_API_PASSWORD,
  );
  await withDb(
    env,
    true,
    async (db) => {
      const [row] = await db.query(
        'SELECT current_user AS name, count(*) > 0 AS ready FROM public.users',
      );
      assert.equal(row.name, targetLogin);
      assert.ok(row.ready);
    },
    true,
  );
}

async function lockRelease(db) {
  const [lock] = await db.query(
    "SELECT pg_try_advisory_lock(hashtext('erp_publish')) AS ok",
  );
  assert.ok(lock.ok);
}

function migrationSource(env) {
  const { DataSource } = require('typeorm');
  return new DataSource({
    type: 'postgres',
    host: env.DB_HOST,
    port: Number(env.DB_PORT || 5432),
    username: env.DB_USERNAME,
    password: env.DB_PASSWORD,
    database: env.DB_NAME,
    ssl: { rejectUnauthorized: true },
    schema: 'public',
    installExtensions: false,
    synchronize: false,
    migrationsRun: false,
    migrations: [path.join(__dirname, '../dist/database/migrations/*.js')],
  });
}
const oldAccess = (env, connect) =>
  connect(env, true, (db) => checkOutgoing(db, originSchema, sourceLogin));

const services = {
  connect: withDb,
  newAccess: checkNewConnection,
  documents: checkDocuments,
  archive,
  source: migrationSource,
  backup,
};

// Production always uses the adapters above. The rehearsal injects only loopback
// connections, a local dump adapter and synthetic object storage.
async function migrationWindow(db, env, file, io = services) {
  checkReleaseFiles();
  await lockRelease(db);
  await db.query("SET TIME ZONE 'UTC'");
  const old = env.DB_API_USERNAME;
  assert.equal(old, sourceLogin);
  assert.ok(
    env.DB_API_NEXT_PASSWORD &&
      env.DB_API_NEXT_PASSWORD !== env.DB_API_PASSWORD,
  );
  const [role] = await db.query(
    'SELECT rolcanlogin AS enabled FROM pg_roles WHERE rolname=$1',
    [old],
  );
  const version = await inspect(db);
  if (role.enabled) {
    assert.equal(version, originSchema);
    for (const suffix of ['', '.json', '.proof'])
      assert.ok(!fs.existsSync(file + suffix));
    const repairSequence = await oldAccess(env, io.connect);
    await io.documents(db, env);
    if (repairSequence) {
      // A separate writer connection cannot see the uncommitted REVOKE.
      await db.query('BEGIN');
      try {
        await db.query("SET LOCAL lock_timeout = '15s'");
        await db.query(
          'REVOKE SELECT, USAGE ON SEQUENCE public.migrations_id_seq FROM erp_api',
        );
        await checkPrivileges(db, originSchema, 'erp_api', true);
        await checkPrivileges(db, originSchema, old, true);
        await db.query('COMMIT');
      } catch (error) {
        await db.query('ROLLBACK');
        throw error;
      }
    } else {
      await checkPrivileges(db, originSchema, 'erp_api', true);
    }
  } else {
    await assertRetired(db, old);
    await checkedDump(file, originSchema);
    if (version === targetVersion) return verifyLocked(db, env, file, io);
    await checkReader(db);
  }
  await prepareLogin(db, targetLogin, env.DB_API_NEXT_PASSWORD);
  await preflightPermissions(db, old);
  await io.newAccess(env);
  const [{ major }] = await db.query(
    "SELECT current_setting('server_version_num')::int / 10000 AS major",
  );
  assert.ok(major >= 16 && major <= 18);
  docker(['image', 'inspect', 'postgres:' + major + '-alpine']);
  const blocked = await retireWriter(db, old);
  if (role.enabled) {
    const documents = await io.archive(db, env);
    await blocked();
    await io.backup(db, env, version, file, undefined, documents);
  }
  const saved = await checkedDump(file, originSchema);
  if (originSchema !== targetVersion && version === originSchema) {
    assert.match(saved.documents, /^[a-f0-9]{64}$/);
    await io.archive(db, env, saved.documents);
    await blocked();
    const source = io.source(env);
    await source.initialize();
    try {
      assert.deepEqual(
        (await db.query(previousSQL))[0].snapshot,
        saved.snapshot,
      );
      await applyReleaseMigration(source, async (runner) => {
        await verify(runner, saved);
        await checkPrivileges(runner, targetVersion, 'erp_api', true);
      });
    } finally {
      await source.destroy();
    }
  }
  await blocked();
  await verifyLocked(db, env, file, io);
}
async function verifyLocked(db, env, file, io = services) {
  assert.equal(env.DB_API_USERNAME, sourceLogin);
  await assertRetired(db, sourceLogin);
  await assertExclusive(db, 'erp_api');
  await checkReader(db);
  await checkPrivileges(db, targetVersion, 'erp_api', true);
  const saved = await checkedDump(file, originSchema);
  assert.match(saved.documents, /^[a-f0-9]{64}$/);
  await verify(db, saved);
  await io.archive(db, env, saved.documents);
  await io.documents(db, env);
  await io.newAccess(env);
}
async function activate(db, env, file, io = services) {
  await lockRelease(db);
  await db.query("SET TIME ZONE 'UTC'");
  await enableNewWriter(db, () => verifyLocked(db, env, file, io), sourceLogin);
}

async function confirmOrigin(env, connect = withDb) {
  checkReleaseFiles();
  assert.equal(env.DB_API_USERNAME, sourceLogin);
  await connect(env, false, async (db) => {
    await db.query('BEGIN READ ONLY');
    await inspect(db, originSchema);
    await assertExclusive(db, sourceLogin);
    const [state] = await db.query(
      'SELECT to_regrole($1) IS NULL AND EXISTS (SELECT id FROM public.users) AS ready',
      [targetLogin],
    );
    assert.ok(state.ready);
    await oldAccess(env, connect);
  });
}

function productionEnv(
  raw = fs.readFileSync(path.join(__dirname, '../.env.production.local')),
) {
  const env = parse(raw);
  assert.ok(
    /^[a-zA-Z0-9_-]+$/.test(env.DB_NAME || '') &&
      env.DB_USERNAME === 'neondb_owner' &&
      (env.DB_API_USERNAME === 'erp_api' ||
        loginPattern.test(env.DB_API_USERNAME)) &&
      env.DB_SSL === 'true' &&
      /^[a-z0-9.-]+\.neon\.tech$/.test(env.DB_HOST) &&
      env.B2_BUCKET === require('./release-target.cjs')().bucket,
  );
  env.DB_HOST = env.DB_HOST.replace('-pooler.', '.');
  return env;
}

async function main(action, file, rescue) {
  assert.ok(
    [
      'inspect',
      'backup',
      'verify',
      'rescue',
      'rollback',
      'migrate',
      'activate',
      'locked',
      'origin',
    ].includes(action),
  );
  if (action !== 'inspect') assert.ok(file);
  if (action === 'rollback') assert.ok(rescue && file !== rescue);
  // Fail before opening a production connection or suspending writes.
  if (action !== 'inspect') {
    for (const dump of action === 'rollback' ? [file, rescue] : [file]) {
      const check = spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-File',
          path.join(__dirname, 'Assert-PrivateBackup.ps1'),
          '-BackupPath',
          path.resolve(dump),
        ],
        { windowsHide: true, stdio: 'ignore' },
      );
      assert.equal(check.status, 0, 'Directorio de respaldo no privado');
    }
  }
  const env = productionEnv();
  checkReleaseFiles();
  if (action === 'activate') {
    assert.equal(rescue, 'VERIFIED-REVISION');
    return withDb(env, false, (db) => activate(db, env, file));
  }
  if (action === 'origin') {
    assert.equal(env.DB_API_USERNAME, sourceLogin);
    for (const suffix of ['', '.json', '.proof'])
      assert.ok(!fs.existsSync(file + suffix));
    return confirmOrigin(env);
  }
  if (action === 'locked') {
    return withDb(env, false, async (db) => {
      await lockRelease(db);
      await db.query("SET TIME ZONE 'UTC'");
      await verifyLocked(db, env, file);
    });
  }
  if (action === 'migrate') {
    assert.equal(rescue, 'AUTHORIZED-MAINTENANCE');
    return withDb(env, false, (db) => migrationWindow(db, env, file));
  }
  if (action === 'inspect')
    assert.ok(file === undefined || file === apiVersion);
  const expected = ['inspect', 'verify', 'rollback'].includes(action)
    ? targetVersion
    : undefined;
  const version = await withDb(env, false, async (db) => {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await db.query("SET LOCAL TIME ZONE 'UTC'");
    const [owner] = await db.query('SELECT current_user AS role');
    assert.equal(owner.role, 'neondb_owner');
    const version = await inspect(db, expected);
    if (action === 'inspect') {
      if (sourceLogin !== targetLogin) await assertRetired(db, sourceLogin);
      await assertExclusive(db, targetLogin);
      const [state] = await db.query(
        "SELECT pg_has_role($1::name,'erp_api','USAGE') AND NOT pg_has_role($1::name,'erp_api','SET') AS active",
        [targetLogin],
      );
      assert.equal(state.active, true);
    }
    if (action === 'verify')
      await verify(db, await checkedDump(file, originSchema));
    if (action === 'rollback') {
      await assertRetired(db, sourceLogin);
      await assertExclusive(db, 'erp_api');
      await checkedDump(file, sourceVersion);
      await checkedDump(rescue, targetVersion);
    }
    if (action !== 'rescue') await checkDocuments(db, env);
    if (action === 'backup' || action === 'rescue')
      await backup(db, env, version, file);
    await db.query('ROLLBACK');
    return version;
  });
  if (action === 'rescue') return;
  const next = version === targetVersion && env.DB_API_USERNAME !== targetLogin;
  if (action !== 'rollback' && action !== 'verify') {
    if (next) assert.ok(env.DB_API_NEXT_PASSWORD);
    await withDb(
      env,
      true,
      async (db) => {
        await db.query('BEGIN READ ONLY');
        await checkPrivileges(
          db,
          version,
          next ? targetLogin : env.DB_API_USERNAME,
        );
        await db.query('ROLLBACK');
      },
      next,
    );
  }
  if (action === 'rollback') {
    const source = migrationSource(env);
    await source.initialize();
    try {
      await withDb(env, false, async (db) => {
        await lockRelease(db);
        await assertRetired(db, sourceLogin);
        await assertExclusive(db, 'erp_api');
        await rollback(source, file, rescue);
      });
    } finally {
      await source.destroy();
    }
  }
}

if (require.main === module)
  void main(...process.argv.slice(2)).catch(() => {
    console.error(
      'Verificación incompleta. Detener la publicación y revisar esquema, acceso, respaldo y documentos en privado.',
    );
    process.exitCode = 1;
  });
module.exports = {
  productionEnv,
  confirmOrigin,
  withDb,
  migrationWindow,
  verifyLocked,
  activate,
  checkDocuments,
  assertExclusive,
  sourceLogin,
  targetLogin,
  releaseLogin,
  prepareLogin,
  retireWriter,
  preflightPermissions,
  dumpSQL,
  assertRetired,
  enableNewWriter,
  checkReader,
  suspendWriter,
  backup,
  historicSQL,
  inspect,
  checkPrivileges,
  checkedDump,
  verify,
  rollback,
};

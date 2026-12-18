// migrate conserva el bloqueo. activate habilita solo el nuevo login.
// No se transfieren secretos a argumentos, archivos de configuración ni logs.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { Client } = require('pg');
const { parse } = require('dotenv');

const { prior, previous, current } = require('../dist/database/release-schema');
const historicalTables = [
  'clients',
  'users',
  'projects',
  'project_details',
  'invoices',
  'debts',
  'materials',
  'purchase_documents',
  'project_orders',
];
const tables = [...historicalTables, 'project_closure_adjustments'];
const versions = [
  { version: '0.2.0', migrations: prior, tables: historicalTables },
  { version: '0.2.1', migrations: previous, tables: historicalTables },
  { version: '0.2.2', migrations: current, tables },
];

function snapshotSQL(version, full) {
  const schema = versions.find((item) => item.version === version);
  assert.ok(schema, 'Unknown schema version');
  const selected = full ? [...schema.tables, 'migrations'] : schema.tables;
  const parts = selected.map((t) => {
    const omit =
      t === 'projects'
        ? version === '0.2.0'
          ? "-'payment_plan'-'additional_number'-'parent_project_id'"
          : version === '0.2.1'
            ? "-'additional_number'-'parent_project_id'"
            : ''
        : t === 'debts' && version === '0.2.0'
          ? "-'recurrence'"
          : '';
    const hash = (expr) =>
      'encode(sha256(convert_to(' + expr + ",'UTF8')),'hex')";
    const rows = hash('(to_jsonb(r)' + omit + ')::text');
    return (
      "'" +
      t +
      "',(SELECT json_build_array(count(*)," +
      hash('coalesce(string_agg(' + rows + " ,'' ORDER BY id),'')") +
      ') FROM public.' +
      t +
      ' r)'
    );
  });
  return 'SELECT json_build_object(' + parts.join(',') + ') AS snapshot';
}
const dumpSQL = snapshotSQL('0.2.2', true);
const historicSQL = snapshotSQL('0.2.1', false);
const previousSQL = snapshotSQL('0.2.1', true);
async function hashFile(file) {
  const h = createHash('sha256');
  for await (const b of fs.createReadStream(file)) h.update(b);
  return h.digest('hex');
}

async function inspect(db, expected) {
  const names = (
    await db.query('SELECT name FROM public.migrations ORDER BY id')
  ).map((r) => r.name);
  const schema = versions.find(
    (item) => JSON.stringify(item.migrations) === JSON.stringify(names),
  );
  assert.ok(schema, 'Unexpected migration ledger');
  if (expected !== undefined) assert.equal(schema.version, expected);
  const [state] =
    await db.query(`SELECT to_regclass('public.project_orders') IS NOT NULL AS orders,
    to_regclass('public.project_closure_adjustments') IS NOT NULL AS adjustments_table,
    EXISTS(SELECT FROM information_schema.columns WHERE table_schema='public' AND table_name='projects'
      AND column_name='payment_plan' AND data_type='jsonb' AND is_nullable='YES') AS plan,
    EXISTS(SELECT FROM information_schema.columns WHERE table_schema='public' AND table_name='projects'
      AND column_name='additional_number' AND data_type='integer' AND is_nullable='NO'
      AND column_default LIKE '%0%') AS additional_number,
    EXISTS(SELECT FROM information_schema.columns WHERE table_schema='public' AND table_name='debts'
      AND column_name='recurrence' AND data_type='character varying' AND is_nullable='NO'
      AND column_default LIKE '%MONTHLY%') AS recurrence,
    EXISTS(SELECT FROM pg_constraint WHERE conrelid='public.debts'::regclass
      AND conname='chk_debt_recurrence' AND convalidated) AS checked,
    (SELECT pg_get_expr(indpred,indrelid) FROM pg_index
      WHERE indexrelid='public.uq_debt_monthly_service'::regclass AND indisunique AND indisvalid) AS predicate,
    to_regclass('public.uq_projects_sheet_additional') IS NOT NULL AS folio_index,
    to_regclass('public.uq_project_active_closure_adjustment') IS NOT NULL AS adjustment_index`);
  assert.ok(state.orders && state.predicate);
  for (const v of [
    [state.plan, schema.version !== '0.2.0'],
    [state.recurrence, schema.version !== '0.2.0'],
    [state.checked, schema.version !== '0.2.0'],
    [/recurrence.*MONTHLY/.test(state.predicate), schema.version !== '0.2.0'],
    [state.adjustments_table, schema.version === '0.2.2'],
    [state.additional_number, schema.version === '0.2.2'],
    [state.folio_index, schema.version === '0.2.2'],
    [state.adjustment_index, schema.version === '0.2.2'],
  ])
    assert.equal(v[0], v[1]);
  console.log('Migraciones verificadas', schema.version, names.at(-1));
  return schema.version;
}

async function checkPrivileges(db, version, role = 'erp_api') {
  const [state] =
    await db.query(`SELECT current_user AS role,has_schema_privilege('public','CREATE') AS ddl,
    has_table_privilege('public.project_orders','INSERT') AS ins,
    has_table_privilege('public.project_orders','DELETE,UPDATE,TRUNCATE,TRIGGER,REFERENCES') AS extra,
    CASE WHEN to_regclass('public.project_closure_adjustments') IS NULL THEN false
      ELSE has_table_privilege('public.project_closure_adjustments','SELECT,INSERT,UPDATE') END AS adjustment_access,
    CASE WHEN to_regclass('public.project_closure_adjustments') IS NULL THEN false
      ELSE has_table_privilege('public.project_closure_adjustments','DELETE,TRUNCATE,TRIGGER,REFERENCES') END AS adjustment_extra`);
  assert.equal(state.role, role);
  assert.equal(state.ddl, false);
  assert.equal(state.ins, true);
  assert.equal(state.extra, false);
  assert.equal(state.adjustment_access, version === '0.2.2');
  assert.equal(state.adjustment_extra, false);
  const schema = versions.find((item) => item.version === version);
  for (const t of schema.tables)
    await db.query('SELECT * FROM public.' + t + ' LIMIT 0');
  const columns = [
    ['projects', 'payment_plan'],
    ['debts', 'recurrence'],
    ...(version === '0.2.2' ? [['projects', 'additional_number']] : []),
  ].filter(
    ([, column]) => version !== '0.2.0' || column === 'additional_number',
  );
  for (const [table, column] of columns) {
    for (const op of ['SELECT', 'INSERT', 'UPDATE']) {
      const [p] =
        await db.query(`SELECT has_table_privilege('public.${table}','${op}') AS inherited
      ${version !== '0.2.0' || column === 'additional_number' ? ",has_column_privilege('public." + table + "','" + column + "','" + op + "') AS usable" : ''}`);
      assert.ok(p.inherited);
      if (version !== '0.2.0' || column === 'additional_number')
        assert.ok(p.usable);
    }
  }
  console.log(
    'Permisos de tablas existentes verificados. Sin concesiones nuevas.',
  );
}

function docker(args, options = {}) {
  const result = spawnSync('docker', args, {
    windowsHide: true,
    timeout: 900000,
    ...options,
  });
  if (result.status !== 0) throw Error('Docker');
  return result.stdout?.toString().trim();
}

async function backup(db, env, version, file, local = false) {
  await inspect(db, version);
  assert.match(file, /\.dump$/i);
  assert.ok(!fs.existsSync(file + '.json'));
  const query = snapshotSQL(version, true);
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
      assert.match(env.DB_NAME, /^erp_smoke_[a-f0-9]+$/);
      docker(
        [
          'exec',
          'contractor-erp-api-db-1',
          'sh',
          '-ec',
          'exec pg_dump -U "$POSTGRES_USER" -Fc ' + env.DB_NAME,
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
  const input = fs.openSync(file, 'r');
  try {
    // Cluster sin red, sin puertos, sin volumen de producción y con base temporal en RAM.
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
        ...(local ? ['--pull=never'] : []),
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
  const sha256 = await hashFile(file);
  fs.writeFileSync(
    file + '.json',
    JSON.stringify({
      sha256,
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

async function checkDocuments(db, env) {
  const refs =
    await db.query(`SELECT 'projects' folder,pdf_path url FROM projects WHERE pdf_path IS NOT NULL
    UNION ALL SELECT 'invoices',pdf_path FROM invoices WHERE pdf_path IS NOT NULL
    UNION ALL SELECT 'purchases',receipt_path FROM purchase_documents WHERE receipt_path IS NOT NULL
    UNION ALL SELECT 'debts',receipt_path FROM debts WHERE receipt_path IS NOT NULL
    UNION ALL SELECT 'orders',pdf_path FROM project_orders`);
  const storage = require('../dist/files/b2-storage').createDocumentStorage({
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

async function verify(db, before) {
  await inspect(db, '0.2.2');
  if (before.version === '0.2.2') {
    // A backend-only change on the same schema must preserve even recent additions.
    assert.deepEqual((await db.query(dumpSQL))[0].snapshot, before.snapshot);
    return;
  }
  assert.deepEqual((await db.query(historicSQL))[0].snapshot, before.historic);
  const [changes] =
    await db.query(`SELECT EXISTS(SELECT FROM public.projects WHERE additional_number <> 0 OR parent_project_id IS NOT NULL)
    OR EXISTS(SELECT FROM public.project_closure_adjustments) AS used`);
  assert.equal(changes.used, false);
  console.log(
    'Datos históricos intactos; valores nuevos conservan los valores iniciales.',
  );
}

// Use the same transaction for the final comparison, TypeORM down and ledger check.
async function rollback(source, file, rescue) {
  const { MigrationExecutor } = require('typeorm');
  const before = await checkedDump(file, '0.2.1');
  const after = await checkedDump(rescue, '0.2.2');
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
    await inspect(runner, '0.2.2');
    assert.deepEqual((await runner.query(dumpSQL))[0].snapshot, after.snapshot);
    await new MigrationExecutor(source, runner).undoLastMigration();
    await inspect(runner, '0.2.1');
    assert.deepEqual(
      (await runner.query(previousSQL))[0].snapshot,
      before.snapshot,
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
const targetLogin = releaseLogin(require('../package.json').version);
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

async function assertExclusive(db, login) {
  // PostgreSQL 16 grants the role creator ADMIN without INHERIT or SET.
  const [state] = await db.query(
    `SELECT NOT EXISTS (
    SELECT FROM pg_roles r WHERE r.rolcanlogin AND r.rolname <> $1
    AND NOT r.rolsuper AND (r.rolname='erp_api' OR
      pg_has_role(r.oid,'erp_api','USAGE') OR pg_has_role(r.oid,'erp_api','SET'))
  ) AS exclusive`,
    [login],
  );
  assert.equal(state.exclusive, true);
}

async function retireWriter(db, role) {
  if (role !== 'erp_api') assert.match(role, loginPattern);
  const blocked = await suspendWriter(db, role);
  if (role !== 'erp_api') {
    await db.query('REVOKE erp_api FROM ' + role);
  }
  await assertRetired(db, role);
  return blocked;
}

async function checkReader(db, login = targetLogin) {
  const [row] = await db.query(
    `
    SELECT rolcanlogin AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
      AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid)
      AND has_column_privilege(r.oid,'public.users','id','SELECT')
      AND NOT has_column_privilege(r.oid,'public.users','password','SELECT')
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
    AND NOT pg_has_role(oid,'neon_superuser','MEMBER') AS ok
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
    AND ($1='erp_api' OR NOT pg_has_role(oid,'erp_api','USAGE')) AS blocked FROM pg_roles WHERE rolname=$1`,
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

// The API account is dedicated to this ERP. Keep it disabled on any failure.
async function migrationWindow(db, env, file) {
  await lockRelease(db);
  const old = env.DB_API_USERNAME;
  const sourceVersion = old === 'erp_api' ? '0.2.1' : '0.2.2';
  const [role] = await db.query(
    'SELECT rolcanlogin AS enabled FROM pg_roles WHERE rolname=$1',
    [old],
  );
  const version = await inspect(db);
  if (role.enabled) {
    assert.equal(version, sourceVersion);
    await withDb(env, true, (db) => checkPrivileges(db, version, old));
    assert.ok(!fs.existsSync(file) && !fs.existsSync(file + '.json'));
    await checkDocuments(db, env);
  } else {
    // Resume only this window, with an intact verified backup.
    await checkedDump(file, sourceVersion);
  }
  assert.ok(
    old !== targetLogin && env.DB_API_NEXT_PASSWORD !== env.DB_API_PASSWORD,
  );
  await prepareLogin(db, targetLogin, env.DB_API_NEXT_PASSWORD);
  await preflightPermissions(db, old);
  await checkNewConnection(env);
  const assertBlocked = await retireWriter(db, old);
  await db.query("SET TIME ZONE 'UTC'");
  if (role.enabled) await backup(db, env, version, file);
  const saved = await checkedDump(file, sourceVersion);
  if (version === '0.2.1') {
    assert.deepEqual((await db.query(previousSQL))[0].snapshot, saved.snapshot);
    await assertBlocked();
    const { DataSource } = require('typeorm');
    const source = new DataSource({
      type: 'postgres',
      host: env.DB_HOST,
      port: Number(env.DB_PORT || 5432),
      username: env.DB_USERNAME,
      password: env.DB_PASSWORD,
      database: env.DB_NAME,
      ssl: { rejectUnauthorized: true },
      installExtensions: false,
      synchronize: false,
      migrationsRun: false,
      migrations: [path.join(__dirname, '../dist/database/migrations/*.js')],
    });
    await source.initialize();
    try {
      await require('../dist/database/release-schema').applyReleaseMigration(
        source,
      );
    } finally {
      await source.destroy();
    }
  }
  await assertBlocked();
  await verify(db, saved);
  await checkDocuments(db, env);
  await assertRetired(db, old);
  await checkReader(db);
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
  const env = parse(
    fs.readFileSync(path.join(__dirname, '../.env.production.local')),
  );
  assert.ok(
    /^[a-zA-Z0-9_-]+$/.test(env.DB_NAME || '') &&
      env.DB_USERNAME === 'neondb_owner' &&
      (env.DB_API_USERNAME === 'erp_api' ||
        loginPattern.test(env.DB_API_USERNAME)) &&
      env.DB_SSL === 'true' &&
      /^[a-z0-9.-]+\.neon\.tech$/.test(env.DB_HOST) &&
      env.B2_BUCKET === 'contractor-erp-documents',
  );
  env.DB_HOST = env.DB_HOST.replace('-pooler.', '.');
  if (action === 'activate') {
    assert.equal(rescue, 'VERIFIED-REVISION');
    return withDb(env, false, async (db) => {
      await lockRelease(db);
      await db.query("SET TIME ZONE 'UTC'");
      await enableNewWriter(
        db,
        async () => {
          await verify(
            db,
            await checkedDump(
              file,
              env.DB_API_USERNAME === 'erp_api' ? '0.2.1' : '0.2.2',
            ),
          );
          await checkDocuments(db, env);
          await checkNewConnection(env);
        },
        env.DB_API_USERNAME,
      );
    });
  }
  if (action === 'migrate') {
    assert.equal(rescue, 'AUTHORIZED-MAINTENANCE');
    return withDb(env, false, (db) => migrationWindow(db, env, file));
  }
  if (action === 'inspect')
    assert.ok(
      file === undefined ||
        versions.some((v) => String(v.migrations.length) === file),
    );
  const expected =
    action === 'inspect' && file
      ? versions.find((v) => String(v.migrations.length) === file).version
      : action === 'verify' || action === 'rollback'
        ? '0.2.2'
        : undefined;
  const version = await withDb(env, false, async (db) => {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await db.query("SET LOCAL TIME ZONE 'UTC'");
    const [owner] = await db.query('SELECT current_user AS role');
    assert.equal(owner.role, 'neondb_owner');
    const version = await inspect(db, expected);
    if (version === '0.2.2' && action === 'inspect') {
      await assertRetired(
        db,
        env.DB_API_USERNAME === targetLogin ? 'erp_api' : env.DB_API_USERNAME,
      );
      await assertExclusive(db, targetLogin);
    }
    if (action === 'verify')
      await verify(
        db,
        await checkedDump(
          file,
          env.DB_API_USERNAME === 'erp_api' ? '0.2.1' : '0.2.2',
        ),
      );
    if (action === 'rollback') {
      await assertRetired(db);
      await assertExclusive(db, 'erp_api');
      await checkedDump(file, '0.2.1');
      await checkedDump(rescue, '0.2.2');
    }
    if (action !== 'rescue') await checkDocuments(db, env);
    if (action === 'backup' || action === 'rescue')
      await backup(db, env, version, file);
    await db.query('ROLLBACK');
    return version;
  });
  if (action === 'rescue') return;
  const next = version === '0.2.2' && env.DB_API_USERNAME !== targetLogin;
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
    const { DataSource } = require('typeorm');
    const source = new DataSource({
      type: 'postgres',
      host: env.DB_HOST,
      port: Number(env.DB_PORT || 5432),
      username: env.DB_USERNAME,
      password: env.DB_PASSWORD,
      database: env.DB_NAME,
      ssl: { rejectUnauthorized: true },
      schema: 'public',
      installExtensions: false,
      migrations: [path.join(__dirname, '../dist/database/migrations/*.js')],
    });
    await source.initialize();
    try {
      await rollback(source, file, rescue);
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

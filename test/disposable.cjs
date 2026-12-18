const { execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const docker = (...args) =>
  execFileSync('docker', args, {
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

async function withCluster(run, major = 16) {
  assert.ok(major === 16 || major === 18);
  assert.ok(!process.env.DOCKER_HOST && !process.env.DOCKER_TLS_VERIFY);
  assert.match(
    docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'),
    /^npipe:\/\/\/\/\.\/pipe\/(docker_engine|dockerDesktopLinuxEngine)$/,
  );
  assert.equal(docker('info', '--format', '{{.OSType}}'), 'linux');
  const database = 'erp_trial_' + randomBytes(10).toString('hex');
  const password = randomBytes(32).toString('hex');
  const id = execFileSync(
    'docker',
    [
      'run',
      '--pull=never',
      '-d',
      '--rm',
      '--tmpfs',
      major === 18 ? '/var/lib/postgresql' : '/var/lib/postgresql/data',
      '-p',
      '127.0.0.1::5432',
      '-e',
      'POSTGRES_PASSWORD',
      '-e',
      'POSTGRES_DB',
      'postgres:' + major + '-alpine',
    ],
    {
      env: {
        ...process.env,
        POSTGRES_PASSWORD: password,
        POSTGRES_DB: database,
      },
      encoding: 'utf8',
      windowsHide: true,
    },
  ).trim();
  assert.match(id, /^[a-f0-9]{64}$/);
  try {
    const port = docker('port', id, '5432/tcp').match(
      /^127\.0\.0\.1:(\d+)$/,
    )?.[1];
    assert.ok(+port > 1024 && +port !== 5432);
    for (let i = 0; ; i++) {
      try {
        docker(
          'exec',
          id,
          'pg_isready',
          '-h',
          '127.0.0.1',
          '-U',
          'postgres',
          '-d',
          database,
        );
        break;
      } catch (error) {
        if (i >= 40) throw error;
        await wait(400);
      }
    }
    const check = docker(
      'exec',
      id,
      'psql',
      '-U',
      'postgres',
      '-d',
      database,
      '-Atc',
      "SELECT current_database()||':'||current_setting('server_version_num')::int/10000",
    );
    assert.equal(check, database + ':' + major);
    const env = { ...process.env };
    for (const k of Object.keys(env))
      if (
        /^(DB_|B2_|PG|ERP_|TAURI_SIGNING_|TELEGRAM_|DATABASE_URL|JWT_|ADMIN_)/i.test(
          k,
        )
      )
        delete env[k];
    await run({
      ...env,
      ERP_TEST_CONTAINER: id,
      NODE_ENV: 'test',
      ERP_RESTORE_TEST: '1',
      TELEGRAM_ENABLED: 'false',
      DB_HOST: '127.0.0.1',
      DB_PORT: port,
      DB_NAME: database,
      DB_USERNAME: 'postgres',
      DB_PASSWORD: password,
      DB_SSL: 'false',
      ADMIN_EMAIL: 'lab@example.com',
      ADMIN_PASSWORD: randomBytes(18).toString('hex'),
      JWT_SECRET: randomBytes(32).toString('hex'),
    });
  } finally {
    docker('stop', '-t', '5', id);
  }
}
module.exports = { withCluster };

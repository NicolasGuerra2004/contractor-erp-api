// Ignore all remote database settings. Never use the manual database.
const { spawnSync, execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const read = (name) =>
  execFileSync(
    'docker',
    ['exec', 'contractor-erp-api-db-1', 'printenv', name],
    { encoding: 'utf8', windowsHide: true },
  ).trim();
const env = {
  ...process.env,
  NODE_ENV: 'test',
  DB_HOST: '127.0.0.1',
  DB_PORT: '5432',
  DB_NAME: 'erp_unused_' + randomUUID().replaceAll('-', ''),
  DB_USERNAME: read('POSTGRES_USER'),
  DB_PASSWORD: read('POSTGRES_PASSWORD'),
  DB_SSL: 'false',
  ADMIN_EMAIL: 'tests@example.com',
  ADMIN_PASSWORD: randomUUID(),
  JWT_SECRET: randomUUID(),
  ERP_RESTORE_TEST: '1',
  TELEGRAM_ENABLED: 'false',
};
for (const key of Object.keys(env))
  if (/^(B2_|PG|TAURI_SIGNING_|TELEGRAM_(BOT|CHAT))/.test(key)) delete env[key];
function run(...args) {
  const child = spawnSync(process.execPath, args, {
    env,
    stdio: 'inherit',
    windowsHide: true,
  });
  if (child.status !== 0) process.exit(child.status ?? 1);
}
if (process.argv[2] === 'smoke') run('test/smoke-local.cjs');
else {
  const jest = [
    '--experimental-vm-modules',
    'node_modules/jest/bin/jest.js',
    '--runInBand',
  ];
  run(...jest);
  run(...jest, '--config', 'test/jest-e2e.json');
}

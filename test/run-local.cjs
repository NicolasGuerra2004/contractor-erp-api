// Give each test command its own loopback-only PostgreSQL instance.
const { execFileSync } = require('node:child_process');
const { withCluster } = require('./disposable.cjs');
withCluster(async (env) => {
  const run = (...args) =>
    execFileSync(process.execPath, args, {
      env,
      stdio: 'inherit',
      windowsHide: true,
    });
  if (process.argv[2] === 'smoke') return run('test/smoke-local.cjs');
  const jest = [
    '--experimental-vm-modules',
    'node_modules/jest/bin/jest.js',
    '--runInBand',
  ];
  run(...jest);
  run(...jest, '--config', 'test/jest-e2e.json');
}).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

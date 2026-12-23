// No provider, private configuration or database is opened by these tests.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { parse } = require('dotenv');
const { credentials } = require('../scripts/release-credentials.cjs');
const { cloud, secret } = require('../scripts/release-cloud.cjs');
const { execFileSync } = require('node:child_process');

function fixture(t) {
  const root = fs.mkdtempSync(
    path.join(require('node:os').tmpdir(), 'erp-writer-'),
  );
  if (process.platform === 'win32')
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "$dir=$env:LAB_DIR; $acl=Get-Acl -LiteralPath $dir; $acl.SetAccessRuleProtection($true,$false); $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.WindowsIdentity]::GetCurrent().User,'FullControl','ContainerInherit,ObjectInherit','None','Allow')); Set-Acl -LiteralPath $dir -AclObject $acl",
      ],
      { env: { ...process.env, LAB_DIR: root } },
    );
  const privateDir = path.join(root, 'release.local', 'private');
  fs.mkdirSync(privateDir, { recursive: true });
  const file = path.join(root, '.env.production.local');
  const initial = randomBytes(32).toString('hex');
  const account = 'api@sample.iam.gserviceaccount.com';
  const original = [
    'ERP_RUNTIME_SERVICE_ACCOUNT=' + account,
    'DB_HOST=db.invalid',
    'DB_NAME=lab',
    'B2_BUCKET=example',
    'DB_API_USERNAME=erp_api',
    'DB_API_PASSWORD=obsolete',
    'DB_API_NEXT_PASSWORD=' + initial,
    '# preserve',
    '',
  ].join('\r\n');
  fs.writeFileSync(file, original);
  const entries = new Map([
    ['erp-api-v0-2-2-password:1', initial],
    ['erp-api-v0-2-2-user:1', 'erp_api_v0_2_2'],
    ...[
      'erp-migrate-password',
      'erp-b2-key-id',
      'erp-b2-application-key',
      'erp-admin-password',
      'erp-jwt',
      'erp-api-password',
    ].map((n) => [n + ':1', n]),
  ]);
  const ref = (name, key = '1') => ({
    valueFrom: { secretKeyRef: { name, key } },
  });
  const vars = {
    DB_USERNAME: ref('erp-api-v0-2-2-user'),
    DB_PASSWORD: ref('erp-api-v0-2-2-password'),
    ADMIN_PASSWORD: ref('erp-admin-password'),
    JWT_SECRET: ref('erp-jwt'),
    B2_KEY_ID: ref('erp-b2-key-id'),
    B2_APPLICATION_KEY: ref('erp-b2-application-key'),
    DB_HOST: { value: 'db.invalid' },
    DB_NAME: { value: 'lab' },
    B2_BUCKET: { value: 'example' },
    DB_SSL: { value: 'true' },
    NODE_ENV: { value: 'production' },
  };
  const options = {
    id: 'A'.repeat(64),
    version: '0.2.3',
    root,
    validate: parse,
    config: {
      previousVersion: '0.2.2',
      previousPackage: 'b'.repeat(64),
      previousApiImage: {
        index: 'sha256:' + '1'.repeat(64),
        linuxAmd64: 'sha256:' + '2'.repeat(64),
      },
    },
    target: {
      service: 'mock',
      project: 'example',
      region: 'local',
      registry: 'registry.invalid/example',
    },
    origin: async (env) => {
      assert.ok(
        env.DB_API_USERNAME === entries.get('erp-api-v0-2-2-user:1') ||
          env.DB_API_USERNAME === 'erp_api_v0_2_3' ||
          env.DB_API_USERNAME === 'erp_api_v0_2_4',
      );
      assert.ok([...entries.values()].includes(env.DB_API_PASSWORD));
    },
  };
  const state = {
    name: 'mock-v0-2-2-bbbbbbbbbbbb',
    account,
    image:
      options.target.registry + '@' + options.config.previousApiImage.index,
    writes: 0,
    adds: 0,
  };
  const spec = () => ({
    serviceAccountName: state.account,
    containers: [
      {
        image: state.image,
        env: Object.entries(vars).map(([name, v]) => ({ name, ...v })),
      },
    ],
  });
  const logs = [];
  const base = 'projects/123/secrets/';
  const api = cloud(options.target, (args, input) => {
    logs.push(args.join(' '));
    const command = args.slice(0, 3).join(' ');
    const name = args.find((a) => a.startsWith('--secret='))?.slice(9);
    const bindings = state.bound
      ? [
          {
            role: 'roles/secretmanager.secretAccessor',
            members: ['serviceAccount:' + account],
          },
        ]
      : [];
    if (command === 'run services describe')
      return JSON.stringify({
        spec: { template: { spec: spec() } },
        status: {
          latestReadyRevisionName: state.ready ?? state.name,
          latestCreatedRevisionName: state.name,
          traffic: [
            {
              revisionName: state.serving ?? state.name,
              percent: state.percent ?? 100,
            },
          ],
          conditions: [{ type: 'Ready', status: 'True' }],
        },
      });
    if (command === 'run revisions describe') {
      assert.equal(args[3], state.name);
      return JSON.stringify({
        metadata: { name: state.name },
        spec: spec(),
        status: {
          imageDigest: state.resolved,
          conditions: [{ type: 'Ready', status: state.condition ?? 'True' }],
        },
      });
    }
    if (command === 'run jobs describe')
      return JSON.stringify({
        spec: {
          template: {
            spec: {
              template: {
                spec: { containers: [{ env: [ref('erp-migrate-password')] }] },
              },
            },
          },
        },
      });
    if (command.startsWith('secrets list '))
      return JSON.stringify(
        [...new Set([...entries.keys()].map((k) => k.split(':')[0]))].map(
          (n) => ({
            name: base + n,
            labels: { purpose: 'contractor-api-writer' },
          }),
        ),
      );
    if (command === 'secrets versions list')
      return JSON.stringify(
        [...entries.keys()]
          .filter((k) => k.startsWith(args[3] + ':'))
          .map((k) => ({
            name: base + k.replace(':', '/versions/'),
            state: k.endsWith(':2')
              ? 'DISABLED'
              : k.endsWith(':3')
                ? 'DESTROYED'
                : 'ENABLED',
          })),
      );
    if (command === 'secrets versions access')
      return Buffer.from(entries.get(name + ':' + args[3])).toString(
        'base64url',
      );
    if (command === 'secrets get-iam-policy ' + secret)
      return JSON.stringify({ bindings });
    state.writes++;
    if (command === 'secrets create ' + secret) return '{}';
    if (command === 'secrets add-iam-policy-binding ' + secret) {
      if (state.denied) throw Error('permission denied');
      state.bound = true;
      return '{}';
    }
    if (command === 'secrets versions add') {
      assert.ok(args.includes('--data-file=-') && args[3] === secret);
      const key = String(7 + 4 * state.adds++);
      entries.set(secret + ':' + key, input.toString());
      if (state.lost) throw Error('timeout');
      return JSON.stringify({ name: base + secret + '/versions/' + key });
    }
    throw Error('unexpected command');
  });
  const read = () => fs.readFileSync(file, 'utf8');
  t.after(() => {
    for (const [k, v] of entries)
      if (k.includes('password') && v.length > 30)
        assert.ok(!logs.join('\n').includes(v));
    assert.ok(!logs.join('\n').includes('obsolete'));
    for (const name of fs.readdirSync(privateDir))
      fs.unlinkSync(path.join(privateDir, name));
    fs.unlinkSync(file);
    for (const folder of [privateDir, path.dirname(privateDir), root])
      fs.rmdirSync(folder);
  });
  const run = (action, overrides) =>
    credentials({
      ...options,
      action,
      api,
      log: (line) => logs.push(line),
      stage: (line) => {
        state.stage = line;
        logs.push(line);
      },
      ...overrides,
    });
  function activate(key) {
    state.name = options.revision =
      'mock-v' +
      options.version.replaceAll('.', '-') +
      '-' +
      options.id.slice(0, 12).toLowerCase();
    vars.DB_USERNAME = {
      value: 'erp_api_v' + options.version.replaceAll('.', '_'),
    };
    vars.DB_PASSWORD = ref(secret, key);
    delete vars.ADMIN_PASSWORD;
  }
  return {
    run,
    activate,
    options,
    state,
    vars,
    entries,
    logs,
    read,
    original,
    privateDir,
    file,
  };
}

void test('0.2.2 CORS correction requires the pinned image and unchanged origin on resume', async (t) => {
  const { run, options, state, vars, original, read, privateDir, activate } =
    fixture(t);
  const {
    previousPackage,
    previousApiImage,
  } = require('../release.config.json');
  options.config = { ...options.config, previousPackage, previousApiImage };
  const base = 'mock-v0-2-2-' + previousPackage.slice(0, 12);
  const name = base + '-cors';
  const registry = options.target.registry + '@';
  const image = registry + previousApiImage.index;
  const resolved = registry + previousApiImage.linuxAmd64;
  Object.assign(state, { name, image, resolved });
  await run('preflight');
  assert.ok(read() === original && state.writes === 0);
  assert.deepEqual(fs.readdirSync(privateDir), []);
  for (const change of [
    { name: base + '-cors-extra' },
    { name: base + '-other' },
    { name: 'mock-v0-2-2-aaaaaaaaaaaa-cors' },
    { ready: base },
    { percent: 99 },
    { account: 'wrong' },
    { image: registry + 'sha256:' + '3'.repeat(64) },
    { image: 'other.invalid/image@' + previousApiImage.index },
    { resolved: registry + 'sha256:' + '4'.repeat(64) },
  ]) {
    const before = { ...state };
    Object.assign(state, change);
    await assert.rejects(run('issue'));
    assert.match(state.stage, /revisión|imagen|cuenta/);
    for (const key of Object.keys(change)) state[key] = before[key];
  }
  vars.DB_PASSWORD.valueFrom.secretKeyRef.key = 'latest';
  await assert.rejects(run('issue'));
  assert.match(state.stage, /referencias/);
  vars.DB_PASSWORD.valueFrom.secretKeyRef.key = '1';
  assert.ok(read() === original && state.writes === 0);
  assert.deepEqual(fs.readdirSync(privateDir), []);
  state.image = resolved;
  state.resolved = previousApiImage.linuxAmd64;
  await run('issue');
  await run('resume');
  state.name = base;
  await assert.rejects(run('resume'));
  assert.match(state.stage, /recibo/);
  state.name = name;
  await run('resume');
  assert.equal(state.adds, 1);
  activate('7');
  await run('verify');
});

void test('legacy drift, numeric pin, interrupted Verify, web only and next backend', async (t) => {
  const {
    run,
    activate,
    options,
    state,
    vars,
    entries,
    logs,
    read,
    original,
    privateDir,
    file,
  } = fixture(t);
  await run('issue');
  assert.ok(
    fs.readFileSync(
      path.join(privateDir, options.id + '.before.env'),
      'utf8',
    ) === original,
  );
  assert.ok(
    parse(read()).DB_API_PASSWORD === parse(original).DB_API_NEXT_PASSWORD,
  );
  assert.ok(logs.some((line) => line.includes('8 → 9')));
  await run('resume');
  await assert.rejects(run('issue'));
  assert.equal(state.adds, 1);
  const pending = read();
  const serving = state.name;
  activate('latest');
  await assert.rejects(run('candidate'));
  activate('1');
  await assert.rejects(run('candidate'));
  activate('7');
  await run('candidate');
  state.serving = state.ready = serving;
  await run('staged');
  await assert.rejects(run('verify'));
  state.condition = 'Unknown';
  await assert.rejects(run('staged'));
  state.condition = 'True';
  state.ready = 'unrelated';
  await assert.rejects(run('staged'));
  state.ready = serving;
  state.percent = 99;
  await assert.rejects(run('staged'));
  state.percent = 100;
  await run('staged');
  assert.equal(state.adds, 1);
  delete state.serving;
  delete state.ready;
  await assert.rejects(run('verify', { id: 'C'.repeat(64) }));
  await assert.rejects(
    run('verify', {
      replace: () => {
        throw Error('interrupted');
      },
    }),
  );
  assert.ok(read() === pending);
  fs.writeFileSync(
    file,
    pending.replace(parse(pending).DB_API_NEXT_PASSWORD, 'invalid'),
  );
  await assert.rejects(run('verify'));
  fs.writeFileSync(file, pending);
  await run('verify');
  const verified = read();
  assert.ok(
    !verified.includes('NEXT_PASSWORD') &&
      parse(verified).DB_API_PASSWORD === entries.get(secret + ':7'),
  );
  await run('verify', {
    replace: () => {
      throw Error('duplicate');
    },
  });
  const writes = state.writes;
  options.config = {
    ...options.config,
    previousVersion: '0.2.3',
    previousPackage: options.id,
  };
  options.id = 'D'.repeat(64);
  await run('web');
  assert.ok(read() === verified && state.writes === writes);
  options.version = '0.2.4';
  entries.set(secret + ':2', 'disabled');
  entries.set(secret + ':3', 'destroyed');
  const origin023 = state.name;
  const pinned = state.image;
  state.image = pinned.replace(/1{64}/, '9'.repeat(64));
  await assert.rejects(run('issue'));
  state.image = pinned;
  vars.DB_PASSWORD.valueFrom.secretKeyRef.key = 'latest';
  await assert.rejects(run('issue'));
  vars.DB_PASSWORD.valueFrom.secretKeyRef.key = '7';
  await run('issue');
  await run('resume');
  await run('resume');
  activate('11');
  state.serving = state.ready = origin023;
  await run('staged');
  await assert.rejects(run('verify'));
  state.percent = 99;
  await assert.rejects(run('staged'));
  state.percent = 100;
  delete state.serving;
  delete state.ready;
  vars.JWT_SECRET.valueFrom.secretKeyRef.key = 'latest';
  await assert.rejects(run('verify'));
  vars.JWT_SECRET.valueFrom.secretKeyRef.key = '1';
  await run('verify');
  assert.equal(state.adds, 2);
  assert.ok(
    parse(read()).DB_API_SECRET_VERSION === '11' &&
      parse(read()).DB_API_PASSWORD === entries.get(secret + ':11'),
  );
  assert.ok(
    logs.some((line) =>
      line.includes('deshabilitadas 1, destruidas 1. Consumo estimado 10 → 11'),
    ),
  );
  assert.ok(logs.some((line) => line.includes('usa erp-migrate-password:1')));
  options.config.previousVersion = '0.2.4';
  options.config.previousPackage = options.id;
  options.id = 'E'.repeat(64);
  options.version = '0.2.5';
  const origin024 = state.name;
  await run('issue');
  await run('resume');
  await run('resume');
  activate('15');
  state.serving = state.ready = origin024;
  await run('staged');
  await assert.rejects(run('verify'));
  delete state.serving;
  delete state.ready;
  await run('verify');
  assert.equal(state.adds, 3);
  assert.equal(parse(read()).DB_API_SECRET_VERSION, '15');
});
void test('unknown origin, account, ambiguous password, role and destination stop before mutation', async (t) => {
  const { run, state, vars, entries, read, original } = fixture(t);
  const saved = { ...state };
  state.name = 'unrelated';
  await assert.rejects(run('issue'));
  state.name = saved.name;
  state.account = 'other';
  await assert.rejects(run('issue'));
  state.account = saved.account;
  await assert.rejects(
    run('issue', {
      origin: async () => {
        throw Error('denied');
      },
    }),
  );
  vars.DB_PASSWORD.valueFrom.secretKeyRef.name = 'erp-api-password';
  await assert.rejects(run('issue'));
  vars.DB_PASSWORD.valueFrom.secretKeyRef.name = 'erp-api-v0-2-2-password';
  entries.set('erp-api-v0-2-2-password:1', 'unknown');
  await assert.rejects(run('issue'));
  assert.ok(state.writes === 0 && read() === original);
});
for (const error of ['lost', 'denied'])
  void test('no blind retry after ' + error, async (t) => {
    const { run, state } = fixture(t);
    state[error] = true;
    await assert.rejects(run('issue'), /timeout|permission denied/);
    await assert.rejects(run('resume'));
    await assert.rejects(run('issue'));
    assert.equal(state.adds, error === 'lost' ? 1 : 0);
  });

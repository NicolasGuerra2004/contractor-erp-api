// Only the coordinator's private path loads this adapter. Values travel via pipes.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

const secret = 'erp-api-writer-password';
const label = 'contractor-api-writer';
const accessor = 'roles/secretmanager.secretAccessor';

function invoke(args, input) {
  // gcloud.cmd requires cmd.exe. Never interpolate arbitrary CLI syntax.
  for (const arg of args) assert.ok(/^[\w.:@/()=-]+$/.test(arg));
  const result = spawnSync(
    'cmd.exe',
    [
      '/d',
      '/s',
      '/c',
      'gcloud.cmd ' + args.map((arg) => '"' + arg + '"').join(' '),
    ],
    {
      windowsVerbatimArguments: true,
      windowsHide: true,
      timeout: 120000,
      input,
      encoding: 'utf8',
      env: {
        ...process.env,
        CLOUDSDK_CORE_DISABLE_FILE_LOGGING: 'true',
        CLOUDSDK_CORE_LOG_HTTP: 'false',
        CLOUDSDK_CORE_DISABLE_PROMPTS: 'true',
        CLOUDSDK_CORE_VERBOSITY: 'error',
        CLOUDSDK_CORE_DISABLE_USAGE_REPORTING: 'true',
      },
    },
  );
  if (result.status !== 0) throw Error('Google Cloud');
  return result.stdout;
}

function cloud({ project, region, service }, run = invoke) {
  const flags = ['--project=' + project, '--quiet'];
  const json = (args, input) =>
    JSON.parse(run([...args, ...flags, '--format=json'], input));
  const describe = (kind, name) =>
    json(['run', kind, 'describe', name, '--region=' + region]);
  const policy = () => json(['secrets', 'get-iam-policy', secret]);
  function checkAccess(account, create = false) {
    const member = 'serviceAccount:' + account;
    if (create) {
      json([
        'secrets',
        'create',
        secret,
        '--replication-policy=automatic',
        '--labels=purpose=' + label,
      ]);
      assert.ok(!policy().bindings?.length);
      json([
        'secrets',
        'add-iam-policy-binding',
        secret,
        '--role=' + accessor,
        '--member=' + member,
        '--condition=None',
      ]);
    }
    const bindings = policy().bindings;
    assert.ok(
      bindings?.length === 1 &&
        bindings[0].role === accessor &&
        !bindings[0].condition &&
        bindings[0].members.length === 1 &&
        bindings[0].members[0] === member,
    );
  }
  function inventory() {
    const counts = { ENABLED: 0, DISABLED: 0, DESTROYED: 0 };
    const enabled = new Set();
    let dedicated = false;
    for (const item of json(['secrets', 'list'])) {
      const name = item.name.split('/').at(-1);
      if (name === secret) {
        assert.ok(item.labels?.purpose === label);
        dedicated = true;
      }
      for (const v of json(['secrets', 'versions', 'list', name])) {
        assert.ok(Object.hasOwn(counts, v.state));
        counts[v.state]++;
        assert.ok(v.name.startsWith(item.name + '/versions/'));
        if (v.state === 'ENABLED')
          enabled.add(name + ':' + v.name.split('/').at(-1));
      }
    }
    return { counts, enabled, dedicated };
  }
  function read(name, number) {
    assert.ok(/^[1-9]\d*$/.test(number));
    const result = run([
      'secrets',
      'versions',
      'access',
      number,
      '--secret=' + name,
      ...flags,
      '--format=get(payload.data)',
    ]).trim();
    assert.ok(/^[A-Za-z0-9_+/-]+={0,2}$/.test(result));
    return Buffer.from(result, 'base64').toString('utf8');
  }
  function add(password) {
    const result = json(
      ['secrets', 'versions', 'add', secret, '--data-file=-'],
      Buffer.from(password),
    );
    const parts = result.name.split('/');
    assert.ok(
      parts.length === 6 &&
        parts[0] === 'projects' &&
        parts[2] === 'secrets' &&
        parts[3] === secret &&
        parts[4] === 'versions' &&
        /^[1-9]\d*$/.test(parts[5]),
    );
    return parts[5];
  }
  return {
    checkAccess,
    inventory,
    read,
    add,
    service: () => describe('services', service),
    revision: (name) => describe('revisions', name),
    job: () => describe('jobs', 'contractor-erp-migrate'),
  };
}
module.exports = { cloud, secret };

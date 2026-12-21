const assert = require('node:assert/strict');
const { randomBytes, createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { parse } = require('dotenv');
const { cloud, secret } = require('./release-cloud.cjs');
const {
  releaseLogin,
  confirmOrigin,
  productionEnv,
} = require('./production.cjs');
const digest = (raw) => createHash('sha256').update(raw).digest('hex');
const number = (v) => typeof v === 'string' && /^[1-9]\d*$/.test(v);
const fields = [
  'DB_API_USERNAME',
  'DB_API_PASSWORD',
  'DB_API_NEXT_PASSWORD',
  'DB_API_SECRET_VERSION',
  'DB_API_PACKAGE',
];
const unchanged = {
  B2_KEY_ID: 'erp-b2-key-id',
  B2_APPLICATION_KEY: 'erp-b2-application-key',
  JWT_SECRET: 'erp-jwt',
};

// Preserve unrelated settings byte for byte. Refuse duplicate or multiline assignments.
function update(raw, values) {
  const expected = parse(raw);
  for (const key of fields) {
    const re = new RegExp(
      '^[ \\t]*(?:export[ \\t]+)?' + key + '[ \\t]*=[^\\r\\n]*(?:\\r?\\n|$)',
      'gm',
    );
    const lines = raw.match(re) ?? [];
    assert.ok(lines.length === Number(Object.hasOwn(expected, key)));
    if (lines.length) assert.ok(parse(lines[0])[key] === expected[key]);
    raw = raw.replace(re, '');
    delete expected[key];
    if (values[key] !== undefined) {
      assert.ok(/^[\w-]+$/.test(values[key]));
      raw += (raw.endsWith('\n') ? '' : '\n') + key + '=' + values[key] + '\n';
      expected[key] = values[key];
    }
  }
  assert.ok(require('node:util').isDeepStrictEqual(parse(raw), expected));
  return raw;
}

function inspectSpec(spec, env, login, version, legacy, stage) {
  stage('cuenta de ejecución de Cloud Run');
  assert.ok(spec.serviceAccountName === env.ERP_RUNTIME_SERVICE_ACCOUNT);
  stage('contenedor y destino de datos de Cloud Run');
  assert.ok(spec.containers.length === 1);
  const entries = spec.containers[0].env;
  const vars = new Map(entries.map((e) => [e.name, e]));
  assert.ok(vars.size === entries.length);
  const literal = (name) => {
    const e = vars.get(name);
    assert.ok(e?.value && !e.valueFrom);
    return e.value;
  };
  assert.ok(
    literal('DB_HOST').replace('-pooler.', '.') === env.DB_HOST &&
      (vars.has('DB_PORT') ? literal('DB_PORT') : '5432') ===
        (env.DB_PORT || '5432') &&
      literal('DB_NAME') === env.DB_NAME &&
      literal('B2_BUCKET') === env.B2_BUCKET &&
      literal('DB_SSL') === 'true' &&
      (!vars.has('NODE_ENV') || literal('NODE_ENV') === 'production'),
  );
  stage('referencias de secretos de Cloud Run');
  const refs = {};
  function reference(field, name, key) {
    const item = vars.get(field);
    const ref = item?.valueFrom?.secretKeyRef;
    assert.ok(
      item &&
        !('value' in item) &&
        ref?.name === name &&
        (key
          ? ref.key === key
          : number(ref.key) || (legacy && ref.key === 'latest')),
    );
    refs[field] = name + ':' + ref.key;
  }
  for (const [field, name] of Object.entries(unchanged)) reference(field, name);
  if (legacy) {
    reference('DB_USERNAME', 'erp-api-v0-2-2-user', '1');
    reference('DB_PASSWORD', 'erp-api-v0-2-2-password', '1');
    reference('ADMIN_PASSWORD', 'erp-admin-password');
  } else {
    assert.ok(
      !vars.has('ADMIN_PASSWORD') &&
        literal('DB_USERNAME') === login &&
        number(version),
    );
    reference('DB_PASSWORD', secret, version);
  }
  for (const e of entries)
    if (e.valueFrom) assert.ok(Object.hasOwn(refs, e.name));
  return refs;
}

function active(api, expected, check, stage, images, legacy = false) {
  stage('lectura del servicio de Cloud Run');
  const { status, spec } = api.service();
  stage('revisión activa, disponibilidad y tráfico exclusivo');
  const name = status.traffic[0]?.revisionName;
  assert.ok(
    status.traffic.length === 1 &&
      status.traffic[0].percent === 100 &&
      (name === expected || (legacy && name === expected + '-cors')) &&
      status.latestReadyRevisionName === name &&
      status.latestCreatedRevisionName === name &&
      status.conditions.filter((c) => c.type === 'Ready' && c.status === 'True')
        .length === 1,
  );
  stage('lectura e identidad de la revisión de Cloud Run');
  const revision = api.revision(name);
  assert.ok(revision.metadata.name === name);
  if (images) {
    // Cloud Run may resolve the pinned OCI index to its
    // Linux AMD64 manifest. Both identities come from the verified api.tar.
    stage('imagen inmutable de la API de origen');
    for (const container of [
      revision.spec.containers[0],
      spec.template.spec.containers[0],
    ])
      assert.ok(images.includes(container.image));
    const resolved = revision.status?.imageDigest;
    if (resolved)
      assert.ok(
        images.some(
          (image) => image === resolved || image.split('@')[1] === resolved,
        ),
      );
  }
  const refs = check(revision.spec);
  const templateRefs = check(spec.template.spec);
  stage('coincidencia de la plantilla y la revisión activa');
  assert.deepEqual(templateRefs, refs);
  return { name, refs };
}

function summary(inventory, refs, adding, log) {
  const { ENABLED, DISABLED, DESTROYED } = inventory.counts;
  const total = ENABLED + DISABLED;
  log('Referencias ' + Object.values(refs).join(', '));
  log(
    'Habilitadas ' +
      ENABLED +
      ', deshabilitadas ' +
      DISABLED +
      ', destruidas ' +
      DESTROYED +
      '. Consumo estimado ' +
      total +
      (adding ? ' → ' + (total + 1) : '') +
      (total + Number(adding) > 6 ? '. Posible exceso sobre seis.' : '.'),
  );
  log(
    'Revisar erp-api-password, latest, otras revisiones, trabajos y consumidores externos.',
  );
}

function jobSummary(api, log) {
  try {
    const containers = api.job().spec.template.spec.template.spec.containers;
    const refs = containers
      .flatMap((c) => c.env ?? [])
      .map((e) => e.valueFrom?.secretKeyRef)
      .filter(Boolean);
    if (
      refs.some((ref) => ref.name === 'erp-migrate-password' && ref.key === '1')
    ) {
      log('contractor-erp-migrate usa erp-migrate-password:1. Conservar.');
    } else
      log(
        'Revisar referencias del trabajo de migración. No retirar su contraseña.',
      );
    if (refs.some((ref) => ref.key === 'latest'))
      log('El trabajo contiene referencias latest.');
  } catch {
    log(
      'Dependencias del trabajo sin confirmar. Conservar erp-migrate-password.',
    );
  }
}

function store(file, data) {
  fs.writeFileSync(file, data, { flag: 'wx', mode: 0o600, flush: true });
}

async function credentials({
  action,
  root,
  id,
  revision,
  target,
  config,
  version,
  api,
  validate,
  origin,
  log,
  stage = () => {},
  replace = fs.renameSync,
}) {
  stage('identidad del paquete y configuración local');
  assert.match(id, /^[A-F0-9]{64}$/);
  const previous = config.previousApiVersion ?? config.previousVersion;
  const old = releaseLogin(previous);
  const login = releaseLogin(version);
  const legacy = previous === '0.2.2';
  const file = path.join(root, '.env.production.local');
  const prefix = path.join(root, 'release.local', 'private', id);
  const receipt = prefix + '.writer.json';
  const raw = fs.readFileSync(file, 'utf8');
  const env = validate(raw);
  stage('formato de ERP_RUNTIME_SERVICE_ACCOUNT en la configuración privada');
  assert.ok(
    /^[a-z0-9-]+@[a-z0-9.-]+\.gserviceaccount\.com$/.test(
      env.ERP_RUNTIME_SERVICE_ACCOUNT,
    ),
  );
  const swap = (body) => {
    const temp = prefix + '-' + randomBytes(8).toString('hex') + '.tmp';
    store(temp, body);
    assert.ok(fs.readFileSync(file, 'utf8') === raw);
    replace(temp, file);
  };
  const previousId = (
    config.previousApiPackage ?? config.previousPackage
  ).toUpperCase();
  function outgoing() {
    stage('identidad e imagen del paquete de origen');
    assert.match(previousId, /^[A-F0-9]{64}$/);
    const name =
      target.service +
      '-v' +
      previous.replaceAll('.', '-') +
      '-' +
      previousId.slice(0, 12).toLowerCase();
    if (legacy) {
      assert.ok(
        previousId === config.previousPackage.toUpperCase() &&
          version === '0.2.3',
      );
    }
    const { index, linuxAmd64 } = config.previousApiImage;
    const images = [index, linuxAmd64].map((value) => {
      assert.match(value, /^sha256:[a-f0-9]{64}$/);
      return target.registry + '@' + value;
    });
    return active(
      api,
      name,
      (spec) =>
        inspectSpec(spec, env, old, env.DB_API_SECRET_VERSION, legacy, stage),
      stage,
      images,
      legacy,
    );
  }
  const web = action === 'web';
  if (web || action === 'issue' || action === 'preflight') {
    stage('versiones de API de origen y destino');
    assert.ok(web ? !legacy && login === old : login !== old);
    const { name, refs } = outgoing();
    stage('inventario de Secret Manager y estado de las referencias');
    const inventory = api.inventory();
    if (action !== 'preflight') summary(inventory, refs, !web, log);
    for (const ref of Object.values(refs))
      if (!ref.endsWith(':latest')) assert.ok(inventory.enabled.has(ref));
    if (legacy) {
      stage('estado inicial del secreto dedicado y configuración pendiente');
      assert.ok(
        !inventory.dedicated &&
          !env.DB_API_SECRET_VERSION &&
          !env.DB_API_PACKAGE,
      );
      stage('lectura y coincidencia del usuario de 0.2.2');
      assert.ok(api.read('erp-api-v0-2-2-user', '1') === old);
    } else {
      stage('identidad y permisos del secreto dedicado');
      assert.ok(inventory.dedicated && env.DB_API_PACKAGE === previousId);
      api.checkAccess(env.ERP_RUNTIME_SERVICE_ACCOUNT);
    }
    stage('lectura de la versión activa en Secret Manager');
    const password = api.read(...refs.DB_PASSWORD.split(':'));
    stage('coincidencia de la credencial activa con la configuración local');
    const drift =
      legacy &&
      env.DB_API_USERNAME === 'erp_api' &&
      password === env.DB_API_NEXT_PASSWORD &&
      password !== env.DB_API_PASSWORD;
    assert.ok(
      drift ||
        (env.DB_API_USERNAME === old &&
          env.DB_API_PASSWORD === password &&
          !env.DB_API_NEXT_PASSWORD),
    );
    if (web) return jobSummary(api, log);
    stage('esquema y permisos del escritor de origen en PostgreSQL');
    await origin({ ...env, DB_API_USERNAME: old, DB_API_PASSWORD: password });
    if (action === 'preflight') return;
    stage('preparación y respaldo de la configuración privada');
    const next = randomBytes(32).toString('base64url');
    assert.ok(next !== password);
    const staged = update(raw, {
      DB_API_USERNAME: old,
      DB_API_PASSWORD: password,
      DB_API_NEXT_PASSWORD: next,
      DB_API_PACKAGE: env.DB_API_PACKAGE,
      DB_API_SECRET_VERSION: env.DB_API_SECRET_VERSION,
    });
    assert.ok(!fs.existsSync(receipt));
    validate(staged);
    store(prefix + '.before.env', raw);
    swap(staged);
    stage('creación y permisos IAM del secreto dedicado');
    if (legacy) api.checkAccess(env.ERP_RUNTIME_SERVICE_ACCOUNT, true);
    stage(
      'creación de la versión de Secret Manager. Conciliar antes de reintentar',
    );
    const key = api.add(next);
    assert.ok(number(key));
    stage('registro privado de la versión creada');
    const final = update(staged, {
      DB_API_USERNAME: login,
      DB_API_PASSWORD: next,
      DB_API_PACKAGE: id,
      DB_API_SECRET_VERSION: key,
    });
    store(
      receipt,
      JSON.stringify({
        id,
        login,
        key,
        sourceRevision: name,
        refs,
        staged: digest(staged),
        final: digest(final),
      }),
    );
    stage('lectura y coincidencia de la versión creada');
    assert.ok(api.read(secret, key) === next);
    return;
  }
  stage('recibo privado, paquete y configuración pendiente');
  assert.ok(['resume', 'staged', 'candidate', 'verify'].includes(action));
  const saved = JSON.parse(fs.readFileSync(receipt, 'utf8'));
  assert.ok(saved.id === id && saved.login === login && number(saved.key));
  const complete = saved.final === digest(raw);
  assert.ok(complete || saved.staged === digest(raw));
  const password = complete ? env.DB_API_PASSWORD : env.DB_API_NEXT_PASSWORD;
  stage('permisos IAM del secreto dedicado');
  api.checkAccess(env.ERP_RUNTIME_SERVICE_ACCOUNT);
  stage('lectura y coincidencia de la versión registrada');
  assert.ok(api.read(secret, saved.key) === password);
  if (action === 'resume') {
    assert.ok(!complete);
    const { name, refs } = outgoing();
    stage('coincidencia del origen con el recibo del paquete');
    assert.ok(saved.sourceRevision === name);
    assert.deepEqual(refs, saved.refs);
    assert.ok(api.read(...refs.DB_PASSWORD.split(':')) === env.DB_API_PASSWORD);
    return;
  }
  stage('identidad de la revisión candidata');
  const expected =
    target.service +
    '-v' +
    version.replaceAll('.', '-') +
    '-' +
    id.slice(0, 12).toLowerCase();
  assert.ok(revision === expected || revision.startsWith(expected + '-'));
  const check = (spec) => {
    const refs = inspectSpec(spec, env, login, saved.key, false, stage);
    for (const field of Object.keys(unchanged))
      assert.ok(refs[field] === saved.refs[field]);
    return refs;
  };
  if (action === 'staged' || action === 'candidate') {
    const candidate = api.revision(revision);
    assert.equal(candidate.metadata.name, revision);
    const refs = check(candidate.spec);
    if (action === 'candidate') return;
    // With zero traffic the service can still advertise the serving revision
    // as latestReady. Require direct proof from the named candidate instead.
    stage('disponibilidad de la revisión sin tráfico');
    const { status, spec } = api.service();
    assert.equal(status.latestCreatedRevisionName, revision);
    assert.ok(
      [revision, saved.sourceRevision].includes(status.latestReadyRevisionName),
    );
    assert.equal(status.traffic.length, 1);
    assert.equal(status.traffic[0].revisionName, saved.sourceRevision);
    assert.equal(status.traffic[0].percent, 100);
    const ready = candidate.status.conditions.filter((c) => c.type === 'Ready');
    assert.equal(ready.length, 1);
    assert.equal(ready[0].status, 'True');
    assert.deepEqual(check(spec.template.spec), refs);
    return;
  }
  const { refs } = active(api, revision, check, stage);
  stage('inventario final de Secret Manager');
  const inventory = api.inventory();
  assert.ok(inventory.dedicated && inventory.enabled.has(refs.DB_PASSWORD));
  summary(inventory, refs, false, log);
  jobSummary(api, log);
  if (!complete) {
    stage('sincronización atómica de la configuración privada');
    const final = update(raw, {
      DB_API_USERNAME: login,
      DB_API_PASSWORD: password,
      DB_API_PACKAGE: id,
      DB_API_SECRET_VERSION: saved.key,
    });
    assert.ok(digest(final) === saved.final);
    swap(final);
  }
}

async function main([action, id, revision], stage) {
  const root = path.resolve(__dirname, '..');
  const check = require('node:child_process').spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-File',
      path.join(__dirname, 'Assert-PrivateBackup.ps1'),
      '-CheckConfig',
    ],
    { windowsHide: true, stdio: 'ignore' },
  );
  assert.ok(check.status === 0);
  stage('destino autorizado y registro de etapas del paquete');
  const target = require('./release-target.cjs')();
  const steps = path.join(root, 'release.local', id + '.steps');
  assert.match(id, /^[A-F0-9]{64}$/);
  if (action === 'issue') {
    assert.ok(fs.readFileSync(steps, 'utf8').trim() === 'Imagen');
    assert.ok(fs.readFileSync(steps + '.pending', 'utf8') === 'Credencial API');
    for (const suffix of ['', '.json', '.proof']) {
      assert.ok(
        !fs.existsSync(
          path.join(root, 'release.local', 'private', id + '.dump' + suffix),
        ),
      );
    }
  }
  if (action === 'verify')
    assert.ok(
      !fs.existsSync(steps + '.pending') &&
        fs.readFileSync(steps, 'utf8').trim().endsWith('Manifiesto final'),
    );
  await credentials({
    action,
    root,
    id,
    revision,
    target,
    config: require('../release.config.json'),
    version: require('../package.json').version,
    api: cloud(target),
    validate: productionEnv,
    origin: confirmOrigin,
    log: console.log,
    stage,
  });
}

if (require.main === module) {
  // Only report fixed labels. Provider errors can contain private data.
  let current = 'permisos locales del operador y directorio privado';
  void main(process.argv.slice(2), (label) => {
    current = label;
  }).catch(() => {
    console.error('Falló el relevo en ' + current + '.');
    process.exitCode = 1;
  });
}
module.exports = { credentials };

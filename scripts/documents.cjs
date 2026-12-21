// Local by default. The private adapter requires an explicit source selection.
// Verification and restore never load credentials or open a network connection.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  privateRoot,
  inventory,
  capture,
  verify,
  restore,
} = require('./document-archive.cjs');

async function main(args) {
  const real = args.at(-1) === '--private';
  if (real) args.pop();
  const [action, id] = args;
  if (action === 'space') {
    assert.ok(!real && args.length === 1, 'Local simulation only');
    const { storage } = require('../test/release-fixture.cjs');
    const { storageReport, usage } = require('./storage-report.cjs');
    const db = {
      query: async (sql) =>
        sql.includes('pg_database_size') || sql.includes('last_loss')
          ? []
          : [{ folder: 'projects', url: '/api/v1/files/projects/base.pdf' }],
    };
    console.log(
      'Simulación local de almacenamiento, sin consumo real ni borrado',
    );
    const quotas = {
      postgresQuota: Number(process.env.ERP_POSTGRES_QUOTA_BYTES),
      documentQuota: Number(process.env.ERP_DOCUMENT_QUOTA_BYTES),
    };
    const simulation = (quota) =>
      [0.8, 0.9].map((ratio) => usage(Math.ceil(quota * ratio), quota, true));
    console.log(
      JSON.stringify(
        {
          inventory: await storageReport(db, storage, quotas),
          simulatedThresholds: {
            postgres: simulation(quotas.postgresQuota),
            documents: simulation(quotas.documentQuota),
          },
        },
        null,
        2,
      ),
    );
    return;
  }
  const offline = ['restore', 'verify'].includes(action);
  assert.ok(offline || ['inventory', 'backup'].includes(action));
  assert.equal(args.length, offline ? 2 : 1);
  if (offline) assert.match(id, /^[a-f0-9]{64}$/);
  const root = privateRoot(!real);
  if (action === 'restore')
    return console.log('Restauración independiente', await restore(root, id));
  if (action === 'verify')
    return console.log(
      'Inventario comprobado',
      id,
      'registros',
      (await verify(root, id)).entries.length,
    );
  async function run(db, storage) {
    if (action === 'backup')
      return console.log(await capture(root, db, storage));
    const report = await inventory(db, storage);
    const destination = path.join(
      fs.mkdtempSync(path.join(root, 'inventory-')),
      'inventory.json',
    );
    fs.writeFileSync(destination, JSON.stringify(report, null, 2), {
      flag: 'wx',
      mode: 0o600,
    });
    console.log('Inventario local', destination);
    console.log({
      references: report.refs.length,
      records: report.entries.length,
      versioned: report.versioned,
      missing: report.missing.length,
    });
    if (report.missing.length) process.exitCode = 1;
  }
  if (!real) {
    const { storage } = require('../test/release-fixture.cjs');
    const db = {
      query: async () => [
        { folder: 'projects', url: '/api/v1/files/projects/base.pdf' },
      ],
    };
    return run(db, storage);
  }
  const { productionEnv, withDb } = require('./production.cjs');
  const env = productionEnv();
  const storage = require('../dist/files/b2-storage').createDocumentStorage({
    ...env,
    NODE_ENV: 'production',
  });
  try {
    await storage.onModuleInit();
    await withDb(env, false, async (db) => {
      await db.query('BEGIN READ ONLY');
      try {
        await run(db, storage);
      } finally {
        await db.query('ROLLBACK');
      }
    });
  } finally {
    storage.onModuleDestroy();
  }
}
main(process.argv.slice(2)).catch(() => {
  console.error(
    'No se pudo completar la operación. Revise el inventario, la integridad y los permisos. Uso: node scripts/documents.cjs space|inventory|backup|verify <id>|restore <id> [--private]',
  );
  process.exitCode = 1;
});

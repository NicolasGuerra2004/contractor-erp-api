// No write or delete operations on the remote store. Archive paths are generated locally.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const folders = [
  'projects',
  'invoices',
  'purchases',
  'debts',
  'orders',
  'supports',
];
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const hex = /^[a-f0-9]{64}$/;
const referencesSQL = `SELECT 'projects' folder,pdf_path url FROM projects WHERE pdf_path IS NOT NULL
 UNION ALL SELECT 'invoices',pdf_path FROM invoices WHERE pdf_path IS NOT NULL
 UNION ALL SELECT 'purchases',receipt_path FROM purchase_documents WHERE receipt_path IS NOT NULL
 UNION ALL SELECT 'debts',receipt_path FROM debts WHERE receipt_path IS NOT NULL
 UNION ALL SELECT 'orders',pdf_path FROM project_orders`;

function privateRoot(synthetic) {
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-File',
      path.join(__dirname, 'DocumentDirectory.ps1'),
      ...(synthetic ? ['-Synthetic'] : []),
    ],
    { windowsHide: true, stdio: 'pipe' },
  );
  const root = path.resolve(
    __dirname,
    '../../contractor-erp-local',
    synthetic ? 'document-lab' : 'document-backups',
  );
  assert.equal(fs.realpathSync(root), root);
  return root;
}
function safeKey(key) {
  assert.match(
    key,
    /^(projects|orders|invoices|purchases|debts|supports)\/[\w.-]+$/,
  );
  const name = key.split('/')[1];
  assert.ok(
    !name.endsWith('.') &&
      !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name),
    'Unsafe filename',
  );
}
const order = (a, b) =>
  Buffer.compare(
    Buffer.from(JSON.stringify(a)),
    Buffer.from(JSON.stringify(b)),
  );
async function documentReferences(db, includeRetired = true) {
  const [schema] = await db.query(
    `SELECT to_regclass('public.retired_documents') IS NOT NULL AS recovery,
      to_regclass('public.project_supports') IS NOT NULL AS supports, to_regclass('public.project_commercial_decisions') IS NOT NULL AS commercial`,
  );
  let sql = referencesSQL;
  if (schema?.supports)
    sql += " UNION ALL SELECT 'supports',pdf_path FROM project_supports";
  if (schema?.commercial)
    sql +=
      " UNION ALL SELECT 'projects',pdf_path FROM project_commercial_decisions WHERE pdf_path IS NOT NULL";
  if (includeRetired && schema?.recovery)
    sql +=
      ' UNION ALL SELECT folder,object_url FROM public.retired_documents WHERE restored_at IS NULL';
  return db.query(sql);
}
async function inventory(db, storage, includeRetired = true) {
  const refs = (await documentReferences(db, includeRetired))
    .map(({ folder, url }) => {
      const key = url.slice('/api/v1/files/'.length);
      safeKey(key);
      assert.ok(
        url === '/api/v1/files/' + key && key.startsWith(folder + '/'),
        'Unexpected reference',
      );
      return key;
    })
    .sort();
  const current = [];
  for (const folder of folders) {
    for await (const item of storage.list(folder)) {
      const key = folder + '/' + item.name;
      safeKey(key);
      current.push({
        key,
        size: item.size,
        modified: item.mtime.toISOString(),
        etag: item.etag ?? null,
      });
    }
  }
  const names = new Set(current.map((r) => r.key.toLowerCase()));
  assert.equal(
    names.size,
    current.length,
    'Duplicate or ambiguous document keys',
  );
  const present = new Set(current.filter((r) => r.size > 0).map((r) => r.key));
  const missing = refs.filter((key) => !present.has(key));
  const entries = [];
  let versioned = typeof storage.versions === 'function';
  if (versioned) {
    try {
      for (const folder of folders)
        for await (const item of storage.versions(folder)) {
          safeKey(item.key);
          assert.ok(
            item.key.startsWith(folder + '/') &&
              typeof item.version === 'string' &&
              item.version.length,
          );
          entries.push({ ...item, etag: item.etag ?? null });
        }
    } catch (e) {
      if (
        entries.length ||
        !(e.name === 'NotImplemented' || e.$metadata?.httpStatusCode === 501)
      )
        throw e;
      versioned = false;
    }
  }
  if (versioned) {
    const latest = entries
      .filter((r) => r.latest && !r.removed)
      .map(({ key, size, modified, etag }) => ({ key, size, modified, etag }));
    assert.deepEqual(
      latest.sort(order),
      current.sort(order),
      'Current versions disagree with live inventory',
    );
    assert.equal(
      new Set(entries.map((r) => JSON.stringify([r.key, r.version]))).size,
      entries.length,
    );
  } else {
    for (const item of current)
      entries.push({ ...item, version: null, latest: true, removed: false });
  }
  return { refs, versioned, entries: entries.sort(order), missing };
}
async function checkFile(file, entry) {
  assert.match(entry.sha256, hex);
  const stat = fs.lstatSync(file);
  assert.ok(stat.isFile() && stat.size === entry.size, 'Invalid stored size');
  const h = createHash('sha256');
  for await (const bytes of fs.createReadStream(file)) h.update(bytes);
  assert.equal(h.digest('hex'), entry.sha256, 'Invalid stored SHA-256');
}
function manifest(root, id) {
  assert.match(id, hex);
  const raw = fs.readFileSync(path.join(root, id + '.json'));
  assert.equal(digest(raw), id, 'Invalid inventory SHA-256');
  const data = JSON.parse(raw);
  assert.equal(data.format, 1);
  return data;
}
function previous(root) {
  const found = fs
    .readdirSync(root)
    .filter((n) => /^[a-f0-9]{64}\.json$/.test(n))
    .map((n) => ({
      id: n.slice(0, -5),
      time: fs.statSync(path.join(root, n)).mtimeMs,
    }))
    .sort((a, b) => b.time - a.time);
  return found[0] && manifest(root, found[0].id);
}
function identity({ key, version, etag, modified, size }) {
  return JSON.stringify([key, version, etag, modified, size]);
}
async function verify(root, id) {
  const data = manifest(root, id);
  for (const item of data.entries) {
    safeKey(item.key);
    if (item.removed) continue;
    assert.match(item.sha256, hex);
    await checkFile(path.join(root, item.sha256 + '.blob'), item);
  }
  return data;
}
async function restore(root, id) {
  const data = await verify(root, id);
  const target = fs.mkdtempSync(path.join(root, 'restore-'));
  for (const [i, entry] of data.entries.entries()) {
    if (entry.removed) continue;
    const file = path.join(
      target,
      entry.latest ? 'current' : 'history/' + i,
      entry.key,
    );
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.copyFileSync(
      path.join(root, entry.sha256 + '.blob'),
      file,
      fs.constants.COPYFILE_EXCL,
    );
    await checkFile(file, entry);
  }
  fs.copyFileSync(
    path.join(root, id + '.json'),
    path.join(target, 'inventory.json'),
    fs.constants.COPYFILE_EXCL,
  );
  assert.equal(
    digest(fs.readFileSync(path.join(target, 'inventory.json'))),
    id,
  );
  return target;
}
async function capture(root, db, storage) {
  const before = await inventory(db, storage);
  assert.equal(before.missing.length, 0, 'Missing referenced documents');
  const known = new Map(
    (previous(root)?.entries ?? [])
      .filter((r) => !r.removed)
      .map((r) => [identity(r), r]),
  );
  const entries = [];
  let downloaded = 0;
  for (const item of before.entries) {
    if (item.removed) {
      entries.push(item);
      continue;
    }
    assert.ok(
      Number.isSafeInteger(item.size) && item.size > 0,
      'Empty or incomplete document',
    );
    const cached = known.get(identity(item));
    if (cached && (item.etag || (item.version && item.version !== 'null'))) {
      assert.match(cached.sha256, hex);
      await checkFile(path.join(root, cached.sha256 + '.blob'), cached);
      entries.push({ ...item, sha256: cached.sha256 });
      continue;
    }
    const stream = await storage.readVersion(
      item.key,
      item.version,
      item.etag ?? undefined,
    );
    const temp = path.join(root, randomUUID() + '.partial');
    try {
      const h = createHash('sha256');
      stream.on('data', (chunk) => h.update(chunk));
      await pipeline(
        stream,
        fs.createWriteStream(temp, { flags: 'wx', mode: 0o600 }),
      );
      const entry = { ...item, sha256: h.digest('hex') };
      await checkFile(temp, entry);
      const blob = path.join(root, entry.sha256 + '.blob');
      if (!fs.existsSync(blob))
        fs.copyFileSync(temp, blob, fs.constants.COPYFILE_EXCL);
      await checkFile(blob, entry);
      entries.push(entry);
      downloaded++;
    } finally {
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    }
  }
  assert.deepEqual(
    await inventory(db, storage),
    before,
    'Source changed during copy',
  );
  const bytes = Buffer.from(
    JSON.stringify({
      format: 1,
      created: new Date().toISOString(),
      ...before,
      entries,
    }),
  );
  const id = digest(bytes);
  const pending = path.join(root, randomUUID() + '.partial');
  fs.writeFileSync(pending, bytes, { flag: 'wx', mode: 0o600 });
  try {
    fs.linkSync(pending, path.join(root, id + '.json'));
  } finally {
    fs.unlinkSync(pending);
  }
  await verify(root, id);
  return { id, downloaded, count: entries.length, versioned: before.versioned };
}
async function compare(root, id, db, storage) {
  const { entries, refs, versioned, missing } = await verify(root, id);
  assert.deepEqual(
    await inventory(db, storage),
    {
      entries: entries.map((item) => {
        const row = { ...item };
        delete row.sha256;
        return row;
      }),
      refs,
      versioned,
      missing,
    },
    'Document evidence no longer matches',
  );
}
async function archive(db, env, expected, fixture) {
  const root = fixture?.root ?? privateRoot(false);
  const storage =
    fixture?.storage ??
    require('../dist/files/b2-storage').createDocumentStorage({
      ...env,
      NODE_ENV: 'production',
    });
  try {
    await storage.onModuleInit();
    if (expected !== undefined) {
      assert.match(expected, hex);
      await compare(root, expected, db, storage);
      return expected;
    }
    const result = await capture(root, db, storage);
    await restore(root, result.id);
    console.log(
      'Documentos comprobados',
      result.count,
      'descargados',
      result.downloaded,
      'con versiones',
      result.versioned,
    );
    return result.id;
  } finally {
    storage.onModuleDestroy();
  }
}
module.exports = {
  documentReferences,
  privateRoot,
  inventory,
  capture,
  verify,
  compare,
  restore,
  archive,
};

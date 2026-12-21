const { inventory } = require('./document-archive.cjs');

function usage(bytes, quota, reliable) {
  const measured = reliable && Number.isSafeInteger(bytes) && bytes >= 0;
  const known = measured && Number.isSafeInteger(quota) && quota > 0;
  const percent = known ? (100 * bytes) / quota : null;
  return {
    bytes: measured ? bytes : null,
    quota: Number.isSafeInteger(quota) && quota > 0 ? quota : null,
    percent: known ? Math.floor(percent * 100) / 100 : null,
    status: !known
      ? 'Sin datos'
      : percent >= 90
        ? 'Alerta 90 %'
        : percent >= 80
          ? 'Aviso 80 %'
          : 'Normal',
  };
}

// Never infer the retirement date from the age of a file or a backup.
async function storageReport(
  db,
  storage,
  { postgresQuota, documentQuota } = {},
) {
  const { entries, refs, missing, versioned } = await inventory(
    db,
    storage,
    false,
  );
  const active = new Set(refs);
  const [database] = await db.query(
    'SELECT pg_database_size(current_database())::text AS bytes',
  );
  const removals = await db.query(`
    WITH last_loss AS (
      SELECT DISTINCT ON (object_url) id, object_url, retired_at
      FROM retired_documents WHERE restored_at IS NULL
      ORDER BY object_url, retired_at DESC, id
    )
    SELECT id,object_url,retired_at,
      ((retired_at AT TIME ZONE 'America/Santiago') + interval '6 months')
        AT TIME ZONE 'America/Santiago' < now() AS review
    FROM last_loss ORDER BY retired_at, id`);
  const losses = new Map(removals.map((row) => [row.object_url, row]));
  const groups = Object.fromEntries(
    ['active', 'retired', 'undated', 'review'].map((name) => [
      name,
      { count: 0, bytes: 0 },
    ]),
  );
  const dated = [];
  let bytes = 0;
  let historicalVersions = 0;
  for (const item of entries) {
    if (item.removed) continue;
    if (!Number.isSafeInteger(item.size) || item.size < 0)
      throw Error('Invalid object size');
    const loss = item.latest && losses.get('/api/v1/files/' + item.key);
    const kind =
      item.latest && active.has(item.key)
        ? 'active'
        : !loss
          ? 'undated'
          : loss.review
            ? 'review'
            : 'retired';
    if (!item.latest) historicalVersions += item.size;
    if (kind === 'review' || kind === 'retired')
      dated.push({
        id: loss.id,
        retiredAt: loss.retired_at,
        bytes: item.size,
        kind,
      });
    groups[kind].bytes += item.size;
    groups[kind].count++;
    bytes += item.size;
  }
  dated.sort((a, b) => Date.parse(a.retiredAt) - Date.parse(b.retiredAt));
  return {
    postgres: usage(
      database?.bytes == null ? null : Number(database.bytes),
      postgresQuota,
      true,
    ),
    documents: usage(bytes, documentQuota, versioned && !missing.length),
    observedBytes: bytes,
    historicalVersions,
    versioned,
    missing: missing.length,
    groups,
    dated,
  };
}
module.exports = { storageReport, usage };

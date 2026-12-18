const assert = require('node:assert/strict');
const {
  sourceVersion,
  targetVersion,
  previous,
  current,
  inspectSchema,
} = require('../dist/database/release-schema');

const business = [
  'clients',
  'users',
  'projects',
  'project_details',
  'invoices',
  'debts',
  'materials',
  'purchase_documents',
  'project_orders',
  'project_closure_adjustments',
];
const technical = ['alert_preferences', 'change_revisions', 'alert_cycles'];
const tables = [...business, ...technical];
const versions = [
  { version: sourceVersion, migrations: previous, tables: business },
  { version: targetVersion, migrations: current, tables },
];
async function inspect(db, expected) {
  const version = await inspectSchema(db);
  if (expected !== undefined) assert.equal(version, expected);
  return version;
}

// JSONB field ordering and byte ordering of primary keys are independent of the
// database locale. All sessions (including pg_restore verification) use UTC.
function snapshotSQL(version, full = true) {
  const schema = versions.find((s) => s.version === version);
  assert.ok(schema);
  const keys = {
    alert_preferences: 'user_id,occurrence',
    change_revisions: 'scope',
    alert_cycles: 'resource_id,family',
  };
  const hash = (expr) =>
    'encode(sha256(convert_to(' + expr + ",'UTF8')),'hex')";
  const parts = [...schema.tables, 'migrations'].map((table) => {
    const omit =
      !full && ['clients', 'projects'].includes(table)
        ? "-'requires_order'"
        : '';
    const row = hash('(to_jsonb(r)' + omit + ')::text');
    const key =
      'convert_to(jsonb_build_array(' +
      (keys[table] ?? 'id') +
      ")::text,'UTF8')";
    const where =
      !full && table === 'migrations'
        ? ' WHERE timestamp<=' + previous.at(-1).slice(-13)
        : '';
    return (
      "'" +
      table +
      "',(SELECT json_build_array(count(*)," +
      hash('coalesce(string_agg(' + row + ",'' ORDER BY " + key + "),'')") +
      ') FROM public.' +
      table +
      ' r' +
      where +
      ')'
    );
  });
  if (full)
    parts.push(
      "'migrations_id_seq',(SELECT json_build_array(last_value,is_called) FROM public.migrations_id_seq)",
    );
  return 'SELECT json_build_object(' + parts.join(',') + ') AS snapshot';
}
const dumpSQL = snapshotSQL(targetVersion);
const previousSQL = snapshotSQL(sourceVersion);
const historicSQL = snapshotSQL(sourceVersion, false);
async function verify(db, before) {
  await inspect(db, targetVersion);
  if (before.version === targetVersion) {
    assert.deepEqual((await db.query(dumpSQL))[0].snapshot, before.snapshot);
    return;
  }
  assert.equal(before.version, sourceVersion);
  assert.deepEqual((await db.query(historicSQL))[0].snapshot, before.historic);
  const [state] =
    await db.query(`SELECT EXISTS(SELECT FROM clients WHERE requires_order IS DISTINCT FROM false)
 OR EXISTS(SELECT FROM projects WHERE requires_order IS NOT NULL)
 OR EXISTS(SELECT FROM alert_preferences) OR EXISTS(SELECT FROM change_revisions)
 OR EXISTS(SELECT FROM alert_cycles) AS used`);
  assert.equal(
    state.used,
    false,
    'Unexpected use of new schema before activation',
  );
}
module.exports = {
  business,
  technical,
  tables,
  versions,
  inspect,
  snapshotSQL,
  dumpSQL,
  previousSQL,
  historicSQL,
  verify,
};

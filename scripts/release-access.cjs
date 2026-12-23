const assert = require('node:assert/strict');
const { versions } = require('./release-data.cjs');
const {
  targetVersion,
  sourceVersion,
} = require('../dist/database/release-schema');
const allowed = {
  project_commercial_decisions: ['SELECT', 'INSERT'],
  creation_receipts: ['SELECT', 'INSERT'],
  project_supports: ['SELECT', 'INSERT'],
  retired_documents: ['SELECT'],
  project_orders: ['SELECT', 'INSERT'],
  project_closure_adjustments: ['SELECT', 'INSERT', 'UPDATE'],
  alert_preferences: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  change_revisions: ['SELECT', 'INSERT', 'UPDATE'],
  alert_cycles: ['SELECT', 'INSERT', 'UPDATE'],
  migrations: [],
};
const operations = [
  'SELECT',
  'INSERT',
  'UPDATE',
  'DELETE',
  'REFERENCES',
  'TRIGGER',
  'TRUNCATE',
];

// Only the read-only origin check may anticipate this one maintenance repair.
async function checkOutgoing(db, version, role) {
  if (version !== '0.2.2' || role !== 'erp_api_v0_2_2')
    return checkPrivileges(db, version, role);
  const [row] = await db.query(`
    SELECT count(*) = 2 AND count(DISTINCT a.privilege_type) = 2 AND bool_and(
      a.grantee = 'erp_api'::regrole AND NOT a.is_grantable
      AND a.privilege_type IN ('SELECT','USAGE')
    ) AS repair
    FROM pg_class s CROSS JOIN LATERAL aclexplode(s.relacl) a
    WHERE s.oid = 'public.migrations_id_seq'::regclass
      AND CASE WHEN a.grantee = 0 THEN true
               ELSE pg_has_role(current_user,a.grantee,'USAGE') END`);
  await checkRole(db, version, role, false, row.repair);
  return row.repair;
}

function checkPrivileges(db, version, role = 'erp_api', asOwner = false) {
  return checkRole(db, version, role, asOwner, false);
}

// Evaluate effective privileges, including inherited and column-only grants.
// The owner checks the candidate inside the grant transaction, before commit.
async function checkRole(db, version, role, asOwner, repair) {
  const schema = versions.find((s) => s.version === version);
  assert.ok(schema);
  const [identity] = await db.query(
    `SELECT current_user AS actual,
 NOT(rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
 AND has_schema_privilege(oid,'public','USAGE') AND NOT has_schema_privilege(oid,'public','CREATE')
 AND NOT EXISTS (SELECT FROM pg_class s WHERE s.relnamespace='public'::regnamespace
 AND NOT ($2::boolean AND s.oid='public.migrations_id_seq'::regclass)
 AND CASE WHEN s.relkind='S' THEN has_sequence_privilege(r.oid,s.oid,'SELECT,USAGE,UPDATE') ELSE false END) AS limited
 FROM pg_roles r WHERE rolname=$1`,
    [role, repair],
  );
  assert.equal(
    identity?.limited,
    true,
    'Unexpected role, DDL or sequence permissions',
  );
  if (!asOwner) assert.equal(identity.actual, role);
  const [{ major }] = await db.query(
    "SELECT current_setting('server_version_num')::int/10000 AS major",
  );
  const checks = major >= 17 ? [...operations, 'MAINTAIN'] : operations;
  const rows = await db.query(
    `SELECT c.relname AS name, op,
 has_table_privilege($1::name,c.oid,op) AS granted,
 has_table_privilege($1::name,c.oid,op||' WITH GRANT OPTION') AS delegable,
 CASE WHEN op IN ('SELECT','INSERT','UPDATE','REFERENCES') THEN
 has_any_column_privilege($1::name,c.oid,op) ELSE false END AS partial,
 CASE WHEN op IN ('SELECT','INSERT','UPDATE','REFERENCES') THEN
 has_any_column_privilege($1::name,c.oid,op||' WITH GRANT OPTION') ELSE false END AS column_grant
 FROM pg_class c CROSS JOIN unnest($2::text[]) AS op
 WHERE c.relnamespace='public'::regnamespace AND c.relname=ANY($3::text[])`,
    [role, checks, [...schema.tables, 'migrations']],
  );
  assert.equal(rows.length, (schema.tables.length + 1) * checks.length);
  for (const r of rows) {
    const permitted = allowed[r.name] ?? [
      'SELECT',
      'INSERT',
      'UPDATE',
      'DELETE',
    ];
    const label = r.name + ' ' + r.op;
    assert.ok(!r.delegable && !r.column_grant, label + ' delegation');
    if (
      (r.name === 'retired_documents' && ['INSERT', 'UPDATE'].includes(r.op)) ||
      (r.name === 'project_supports' && r.op === 'UPDATE')
    ) {
      assert.ok(!r.granted && r.partial, label + ' requires column grants');
      const columns = await db.query(
        `SELECT attname FROM pg_attribute
          WHERE attrelid=$3::regclass AND attnum>0 AND NOT attisdropped
            AND has_column_privilege($1::name,attrelid,attnum,$2) ORDER BY attname`,
        [role, r.op, 'public.' + r.name],
      );
      assert.deepEqual(
        columns.map((c) => c.attname),
        r.name === 'project_supports'
          ? ['pdf_path', 'updated_at', 'version']
          : r.op === 'UPDATE'
            ? ['restored_at', 'restored_by']
            : ['folder', 'object_url', 'retired_by', 'source_id'],
      );
      continue;
    }
    if (!permitted.includes(r.op))
      assert.ok(!r.granted && !r.partial, label + ' excess');
    else if (allowed[r.name] || r.op !== 'DELETE')
      assert.ok(r.granted, label + ' missing');
  }
  if (version === targetVersion || version === sourceVersion) {
    const [state] = await db.query(
      `SELECT bool_and(has_column_privilege($1::name,t,'requires_order',op)) AS usable
   FROM unnest(ARRAY['public.clients','public.projects']) t CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE']) op`,
      [role],
    );
    assert.ok(state.usable);
  }
}

async function assertExclusive(db, login) {
  const [state] = await db.query(
    `SELECT
 NOT EXISTS (SELECT FROM pg_prepared_xacts WHERE database=current_database())
 AND NOT EXISTS (SELECT FROM pg_stat_activity WHERE datname=current_database()
  AND usename=current_user AND pid<>pg_backend_pid() AND backend_type='client backend'
  AND xact_start IS NOT NULL AND backend_xid IS NOT NULL)
 AND NOT EXISTS (
 SELECT FROM pg_roles r WHERE CASE WHEN r.rolname='neon_service' THEN NOT (
   r.rolcanlogin AND NOT r.rolsuper
   AND pg_has_role(r.oid,to_regrole('neon_superuser'),'MEMBER') IS TRUE
   AND pg_has_role(r.oid,'pg_write_all_data','USAGE')
   AND NOT pg_has_role(r.oid,'erp_api','MEMBER')
   AND NOT EXISTS (SELECT FROM pg_auth_members WHERE roleid=r.oid)
   AND NOT EXISTS (SELECT FROM pg_stat_activity WHERE usesysid=r.oid)
   -- Inherited writes are expected here. Direct grants and ownership are not.
   AND NOT EXISTS (
     SELECT FROM pg_class c WHERE c.relnamespace='public'::regnamespace
     AND (c.relowner=r.oid
       OR EXISTS (SELECT FROM aclexplode(c.relacl) p WHERE p.grantee=r.oid)
       OR EXISTS (SELECT FROM pg_attribute a CROSS JOIN LATERAL aclexplode(a.attacl) p
                  WHERE a.attrelid=c.oid AND p.grantee=r.oid))
   )
 )
 ELSE (r.rolcanlogin OR EXISTS(
  SELECT FROM pg_stat_activity a WHERE a.usesysid=r.oid AND a.datname=current_database()))
 AND r.rolname NOT IN ($1,current_user)
 AND NOT r.rolsuper AND (r.rolname='erp_api' OR pg_has_role(r.oid,'erp_api','USAGE')
 OR pg_has_role(r.oid,'erp_api','SET') OR EXISTS(
 SELECT FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p','v','f')
 AND (has_table_privilege(r.oid,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
 OR has_any_column_privilege(r.oid,c.oid,'INSERT,UPDATE,REFERENCES'))))
 END) AS exclusive`,
    [login],
  );
  assert.equal(state.exclusive, true, 'Unexpected writer');
}
module.exports = { assertExclusive, checkPrivileges, checkOutgoing };

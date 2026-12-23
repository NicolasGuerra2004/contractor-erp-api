import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DataSource, MigrationExecutor, QueryRunner } from 'typeorm';

export const sourceVersion = '0.2.4';
export const targetVersion = '0.2.5';
export const previous = [
  'InitialSchema1797278184130',
  'AuditHardening1797280876087',
  'AddUserSessionVersion1797304599986',
  'FinancialRecordVersions1797336000000',
  'FinalIntegrity1797340000000',
  'FolioWorkflow1797350000000',
  'PaymentPlans1797360000000',
  'ClosureAdjustmentsAndAdditionalProjects1797370000000',
  'InvoiceWorkflow1797380000000',
  'AlertPreferences1797390000000',
  'RetiredDocuments1797400000000',
];
export const pending = [
  'CommercialDecisions1798000000000',
  'OperationRecovery1798100000000',
];
export const current = [...previous, ...pending];

// Historical rehearsals must use the exact published ledger before testing additions.
export const publishedMigrationFiles = current.map((name) =>
  join(
    __dirname,
    'migrations',
    name.slice(-13) + '-' + name.slice(0, -13) + '.js',
  ),
);

// Pin the compiler output used by the job and the host, including module-level constants.
const compiled = {
  '1797278184130-InitialSchema.js':
    '751f8699952f4ac6f3e6f516f8dd2dc3a68a17deb4d10d83893b603eca531274',
  '1797280876087-AuditHardening.js':
    'e8effa7c028262eb0b9e49ed6e1b8423b9e1f9892c64c1d261de2f16e8f530b7',
  '1797304599986-AddUserSessionVersion.js':
    '416b7bd989296e39adcc0af673b3f4ff7a61e451c56776907b78addc35506bd0',
  '1797336000000-FinancialRecordVersions.js':
    '558a1328a454e312a90fd29ffb59536075e5fe13951135cb3fc35373d5467ad2',
  '1797340000000-FinalIntegrity.js':
    '623c8b449f8a36f5c277f829bffde1228ad2c0d5f009da3351b95d64f2abaf07',
  '1797350000000-FolioWorkflow.js':
    '191defdbdbd251667bb3642816279fedf6a5e656b98638c70ef063dba8f0b29c',
  '1797360000000-PaymentPlans.js':
    '7f5a907d273bd353044533bbbc8a7ebaee3deb9452b7793781e8a5d0c5c6a7ff',
  '1797370000000-ClosureAdjustmentsAndAdditionalProjects.js':
    '115fa1f16d7f88b1c91b2c4eeac7a8d22792deb10a662273f524989adc2ec414',
  '1797380000000-InvoiceWorkflow.js':
    'faf372731f5fb17fedb85a84647dc873439e1e1610502b6997cf575544dd3bcf',
  '1797390000000-AlertPreferences.js':
    '3bb42954eb0e45c389fc6397f03f925779ac17bdbdc4273aacc03916a6f0c3c9',
  '1797400000000-RetiredDocuments.js':
    'bddb8b89196a5fa148614409f211495853b8ea8cd8f10af41e92c2604f62bfd1',
  '1798000000000-CommercialDecisions.js':
    '48abd1c1617f3ae10ac07c9449d4efe6ff848bc75fd5a9fde33c6cfcdc1c388c',
  '1798100000000-OperationRecovery.js':
    'c950498787ee52d1fb74f7f7ba1f39950534c05deb654204cf202480f537b899',
};
export function checkReleaseFiles() {
  checkDirectory('migrations', compiled);
}
function checkDirectory(folder: string, compiled: Record<string, string>) {
  const dir = join(__dirname, folder);
  if (!isDeepStrictEqual(readdirSync(dir).sort(), Object.keys(compiled).sort()))
    throw Error('Unexpected compiled migration files');
  for (const [name, hash] of Object.entries(compiled)) {
    const text = readFileSync(join(dir, name), 'utf8').replaceAll('\r\n', '\n');
    if (createHash('sha256').update(text).digest('hex') !== hash)
      throw Error('Unexpected migration content: ' + name);
  }
}

// Generated from a fresh replay of the original migrations. Exclude extension-owned
// objects and physical identifiers. Reject unknown server renderings for manual review.
const catalog = `WITH relations AS (
 SELECT c.oid,c.relname,c.relkind,c.relrowsecurity,c.relpersistence
 FROM pg_class c WHERE c.relnamespace='public'::regnamespace
 AND c.relkind IN ('r','p','S','v','m','f')
 AND NOT EXISTS(SELECT FROM pg_depend d WHERE d.classid='pg_class'::regclass
 AND d.objid=c.oid AND d.deptype='e')
), definitions AS (
 SELECT json_build_array('relation',relname,relkind,relrowsecurity,relpersistence)::text AS item FROM relations
 UNION ALL SELECT json_build_array('column',relname,a.attname,format_type(a.atttypid,a.atttypmod),a.attnotnull,
 a.attidentity,a.attgenerated,pg_get_expr(d.adbin,d.adrelid))::text
 FROM relations r JOIN pg_attribute a ON a.attrelid=r.oid
 LEFT JOIN pg_attrdef d ON d.adrelid=r.oid AND d.adnum=a.attnum
 WHERE a.attnum>0 AND NOT a.attisdropped
 UNION ALL SELECT json_build_array('key',relname,c.conname,c.convalidated,pg_get_constraintdef(c.oid))::text
 FROM relations r JOIN pg_constraint c ON c.conrelid=r.oid WHERE c.contype<>'n'
 UNION ALL SELECT json_build_array('index',relname,i.indisvalid,i.indisready,pg_get_indexdef(i.indexrelid))::text
 FROM relations r JOIN pg_index i ON i.indrelid=r.oid
 UNION ALL SELECT json_build_array('trigger',relname,t.tgenabled,pg_get_triggerdef(t.oid))::text
 FROM relations r JOIN pg_trigger t ON t.tgrelid=r.oid WHERE NOT t.tgisinternal
 UNION ALL SELECT json_build_array('function',p.proname,p.prosecdef,p.proconfig,p.prosrc,pg_get_function_identity_arguments(p.oid))::text
 FROM pg_proc p WHERE p.pronamespace='public'::regnamespace
 AND NOT EXISTS(SELECT FROM pg_depend d WHERE d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e')
 UNION ALL SELECT json_build_array('enum',t.typname,e.enumlabel,e.enumsortorder)::text
 FROM pg_type t JOIN pg_enum e ON e.enumtypid=t.oid WHERE t.typnamespace='public'::regnamespace
)
SELECT encode(sha256(convert_to(string_agg(item,chr(10) ORDER BY item COLLATE "C"),'UTF8')),'hex') AS fingerprint FROM definitions`;
const fingerprints = {
  [sourceVersion]:
    '8b56bcf47a906a679d828630e0b106a37572ca20bf413f4715e7d2d6d06ca714',
  [targetVersion]:
    '6915d15457a1fbf2b978ca68b1b902f31b911b55b8e7dd0cfb759ba82d595582',
};
export async function inspectSchema(db: Pick<QueryRunner, 'query'>) {
  const rows = (await db.query(
    'SELECT name,timestamp::text AS stamp FROM public.migrations ORDER BY id',
  )) as { name: string; stamp: string }[];
  const matches = (names: string[]) =>
    isDeepStrictEqual(
      rows,
      names.map((name) => ({ name, stamp: name.slice(-13) })),
    );
  const version = matches(previous)
    ? sourceVersion
    : matches(current)
      ? targetVersion
      : undefined;
  if (!version) throw Error('Unknown or incomplete migration ledger');
  const [state] = (await db.query(catalog)) as { fingerprint: string }[];
  if (state.fingerprint !== fingerprints[version])
    throw Error('Unexpected database schema for ' + version);
  return version;
}

export async function applyReleaseMigration(
  db: DataSource,
  validate?: (runner: QueryRunner) => Promise<void>,
) {
  checkReleaseFiles();
  const expected = targetVersion;
  const names = db.migrations.map((m) => m.name ?? m.constructor.name).sort();
  if (!isDeepStrictEqual(names, [...current].sort()))
    throw Error('Unexpected TypeORM migration list');
  const runner = db.createQueryRunner();
  await runner.connect();
  try {
    await runner.startTransaction();
    await runner.query("SET LOCAL lock_timeout='15s'");
    await runner.query("SET LOCAL TIME ZONE 'UTC'");
    await runner.query('SET LOCAL search_path=public');
    await runner.query('LOCK TABLE public.migrations IN ACCESS EXCLUSIVE MODE');
    const origin = await inspectSchema(runner);
    if (origin === expected) {
      await validate?.(runner);
      await runner.commitTransaction();
      return [];
    }
    if (origin !== sourceVersion) throw Error('Unexpected migration origin');
    // nextval alone survives a rollback. Restart at the same next ID inside
    // this transaction so a failed second migration also restores the sequence.
    const [sequence] = (await runner.query(
      'SELECT last_value::int AS last, is_called AS called FROM public.migrations_id_seq',
    )) as { last: number; called: boolean }[];
    const next = sequence.last + Number(sequence.called);
    if (!Number.isSafeInteger(next) || next <= 0)
      throw Error('Invalid migration sequence');
    await runner.query(
      'ALTER SEQUENCE public.migrations_id_seq RESTART WITH ' + next,
    );
    const executor = new MigrationExecutor(db, runner);
    executor.transaction = 'all';
    const applied = await executor.executePendingMigrations();
    if (
      !isDeepStrictEqual(
        applied.map((m) => m.name),
        pending,
      ) ||
      (await inspectSchema(runner)) !== expected
    )
      throw Error('Unexpected migration result');
    await validate?.(runner);
    await runner.commitTransaction();
    return applied;
  } catch (error) {
    if (runner.isTransactionActive) await runner.rollbackTransaction();
    throw error;
  } finally {
    await runner.release();
  }
}

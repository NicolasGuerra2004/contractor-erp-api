import { isDeepStrictEqual } from 'node:util';
import type { DataSource } from 'typeorm';

export const prior = [
  'InitialSchema1797278184130',
  'AuditHardening1797280876087',
  'AddUserSessionVersion1797304599986',
  'FinancialRecordVersions1797336000000',
  'FinalIntegrity1797340000000',
  'FolioWorkflow1797350000000',
];
export const previous = [...prior, 'PaymentPlans1797360000000'];
export const current = [
  ...previous,
  'ClosureAdjustmentsAndAdditionalProjects1797370000000',
];

// A retry after a completed 0.2.2 migration is a no-op.
export async function applyReleaseMigration(db: DataSource) {
  const installed = async () => {
    const rows = await db.query<{ name: string }[]>(
      'SELECT name FROM public.migrations ORDER BY id',
    );
    return rows.map((row) => row.name);
  };
  const names = await installed();
  const available = db.migrations
    .map((m) => m.name ?? m.constructor.name)
    .sort();
  if (!isDeepStrictEqual(available, [...current].sort()))
    throw new Error('Unexpected migration list for 0.2.2');
  if (isDeepStrictEqual(names, current)) return [];
  if (!isDeepStrictEqual(names, previous))
    throw new Error('Expected schema 0.2.1');
  const applied = await db.runMigrations({ transaction: 'all' });
  if (
    applied.length !== 1 ||
    applied[0].name !== current.at(-1) ||
    !isDeepStrictEqual(await installed(), current)
  )
    throw new Error('Unexpected migration result for 0.2.2');
  return applied;
}

import { DataSource } from 'typeorm';
import source from '../config/typeorm.config';
import { B2DocumentStorage, createDocumentStorage } from './b2-storage';
import { DocumentStorage, LocalDocumentStorage } from './document-storage';
import { FileFolder } from './enums/file-folder.enum';

export async function inventory(
  db: DataSource,
  root: string | DocumentStorage,
) {
  const storage =
    typeof root === 'string' ? new LocalDocumentStorage(root) : root;
  const [schema] = await db.query(
    "SELECT to_regclass('public.project_supports') IS NOT NULL AS supports, to_regclass('public.project_commercial_decisions') IS NOT NULL AS commercial",
  );
  const rows: { folder: string; url: string; id: string }[] = await db.query(`
    SELECT 'projects' AS folder, pdf_path AS url, id FROM projects WHERE pdf_path IS NOT NULL
    ${schema.commercial ? "UNION ALL SELECT 'projects', pdf_path, project_id FROM project_commercial_decisions WHERE pdf_path IS NOT NULL" : ''}
    ${schema.supports ? "UNION ALL SELECT 'supports', pdf_path, id FROM project_supports" : ''}
    UNION ALL SELECT 'orders', pdf_path, id FROM project_orders
    UNION ALL SELECT 'invoices', pdf_path, id FROM invoices WHERE pdf_path IS NOT NULL
    UNION ALL SELECT 'purchases', receipt_path, id FROM purchase_documents WHERE receipt_path IS NOT NULL
    UNION ALL SELECT 'debts', receipt_path, id FROM debts WHERE receipt_path IS NOT NULL
  `);
  const references = new Map(
    rows.map((row) => [row.folder + ':' + row.url, row.id]),
  );
  const files = [];
  for (const folder of Object.values(FileFolder)) {
    for await (const { name, size, mtime } of storage.list(folder)) {
      const url = `/api/v1/files/${folder}/${name}`;
      const recordId = references.get(folder + ':' + url);
      files.push({
        folder,
        file: name,
        bytes: size,
        referenced: !!recordId,
        record_id: recordId ?? null,
        modified_at: mtime.toISOString(),
        age_days: Math.floor((Date.now() - mtime.getTime()) / 86400000),
      });
    }
  }
  return files;
}

async function printInventory() {
  if (source.options.type !== 'postgres')
    throw new Error('PostgreSQL required');
  const db = new DataSource({
    ...source.options,
    entities: [],
    migrations: [],
    installExtensions: false,
    extra: { options: '-c default_transaction_read_only=on' },
  });
  const storage = createDocumentStorage();
  try {
    if (storage instanceof B2DocumentStorage) await storage.onModuleInit();
    await db.initialize();
    console.log(JSON.stringify(await inventory(db, storage), null, 2));
  } finally {
    if (storage instanceof B2DocumentStorage) storage.onModuleDestroy();
    if (db.isInitialized) await db.destroy();
  }
}

if (require.main === module) {
  void printInventory().catch(() => {
    console.error(
      'Inventory failed. Check the database connection and document storage permissions.',
    );
    process.exitCode = 1;
  });
}

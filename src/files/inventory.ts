import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { DataSource } from 'typeorm';
import source from '../config/typeorm.config';
import { FileFolder } from './enums/file-folder.enum';

export async function inventory(
  db: DataSource,
  root = join(process.cwd(), 'static', 'uploads'),
) {
  const rows: { folder: string; url: string; id: string }[] = await db.query(`
    SELECT 'projects' AS folder, pdf_path AS url, id FROM projects WHERE pdf_path IS NOT NULL
    UNION ALL SELECT 'invoices', pdf_path, id FROM invoices WHERE pdf_path IS NOT NULL
    UNION ALL SELECT 'purchases', receipt_path, id FROM purchase_documents WHERE receipt_path IS NOT NULL
    UNION ALL SELECT 'debts', receipt_path, id FROM debts WHERE receipt_path IS NOT NULL
  `);
  const references = new Map(
    rows.map((row) => [row.folder + ':' + row.url, row.id]),
  );
  const files = [];
  for (const folder of Object.values(FileFolder)) {
    const directory = join(root, folder);
    const entries = await readdir(directory, { withFileTypes: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return [];
        throw error;
      },
    );
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const { size, mtime } = await stat(join(directory, entry.name));
      const url = `/api/v1/files/${folder}/${entry.name}`;
      const recordId = references.get(folder + ':' + url);
      files.push({
        folder,
        file: entry.name,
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
  await db.initialize();
  try {
    console.log(JSON.stringify(await inventory(db), null, 2));
  } finally {
    await db.destroy();
  }
}

if (require.main === module) {
  void printInventory().catch(() => {
    console.error(
      'Inventory failed. Check the database connection and upload directory permissions.',
    );
    process.exitCode = 1;
  });
}

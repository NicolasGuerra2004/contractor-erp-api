import type { EntityManager } from 'typeorm';
import { FileFolder } from './enums/file-folder.enum';

// Every upload receives a new immutable key. The URL is stored only on the server.
export async function retireDocument(
  manager: EntityManager,
  folder: FileFolder,
  id: string,
  url: string | null | undefined,
  actor: string,
) {
  if (!url) return;
  await manager.query(
    'INSERT INTO retired_documents(folder,source_id,object_url,retired_by) VALUES ($1,$2,$3,$4)',
    [folder, id, url, actor],
  );
}

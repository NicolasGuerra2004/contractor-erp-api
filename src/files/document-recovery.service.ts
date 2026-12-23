import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type { PaginationDto } from '../common/dto/pagination.dto';
import { versionConflict } from '../common/utils/version.util';
import { DocumentStorage } from './document-storage';
import { FileFolder } from './enums/file-folder.enum';
import { fileExtensions } from './helpers/file-namer.helper';
import { retireDocument } from './retire-document';

const sources = {
  supports: ['project_supports', 'pdf_path'],
  projects: ['projects', 'pdf_path'],
  invoices: ['invoices', 'pdf_path'],
  purchases: ['purchase_documents', 'receipt_path'],
  debts: ['debts', 'receipt_path'],
} as const;
type Entry = {
  id: string;
  folder: keyof typeof sources;
  source_id: string;
  object_url: string;
  retired_at: Date;
  retired_by: string;
  label: string | null;
  current_url: string | null;
  allowed: boolean;
  revision: string;
};

// Include the parent state and the current attachment in the confirmation.
// Debts do not have a commercial version, so also compare the row revision.
const details = `
SELECT r.id,r.folder,r.source_id,r.object_url,r.retired_at,r.retired_by,
  coalesce(p.pdf_path,i.pdf_path,b.receipt_path,d.receipt_path,s.pdf_path) AS current_url,
  coalesce(nullif(concat_ws('-',p.sheet,nullif(p.additional_number,0)),''),
    coalesce(i.sii_number::text,CASE WHEN i.id IS NOT NULL THEN 'Borrador' END),
    coalesce(s.reference,s.kind),b.document_number, d.service_type::text || ' ' || d.period) AS label,
  coalesce(p.status IN ('PENDING','COMPLETED'),
    CASE WHEN i.id IS NOT NULL THEN i.status='PENDING' AND owner.status IN ('PENDING','COMPLETED') END,
    CASE WHEN s.id IS NOT NULL THEN sp.status IN ('PENDING','COMPLETED') END, CASE WHEN b.id IS NOT NULL THEN true END, NOT d.is_paid, false) AS allowed,
  encode(sha256(convert_to(jsonb_build_array(r.id,s.xmin,sp.xmin,p.xmin,i.xmin,owner.xmin,b.xmin,d.xmin,
    p.version,i.version,b.version,p.pdf_path,i.pdf_path,b.receipt_path,d.receipt_path)::text,'UTF8')),'hex') AS revision
FROM retired_documents r
LEFT JOIN project_supports s ON r.folder='supports' AND s.id=r.source_id
LEFT JOIN projects sp ON sp.id=s.project_id
LEFT JOIN projects p ON r.folder='projects' AND p.id=r.source_id
LEFT JOIN invoices i ON r.folder='invoices' AND i.id=r.source_id
LEFT JOIN projects owner ON owner.id=i.project_id
LEFT JOIN purchase_documents b ON r.folder='purchases' AND b.id=r.source_id
LEFT JOIN debts d ON r.folder='debts' AND d.id=r.source_id
WHERE r.restored_at IS NULL`;

@Injectable()
export class DocumentRecoveryService {
  constructor(
    private readonly db: DataSource,
    private readonly storage: DocumentStorage,
  ) {}

  async list({ limit = 15, offset = 0 }: PaginationDto) {
    const rows: Entry[] = await this.db.query(
      details + ' ORDER BY r.retired_at DESC,r.id LIMIT $1 OFFSET $2',
      [limit, offset],
    );
    const [count] = (await this.db.query(
      'SELECT count(*)::int AS total FROM retired_documents WHERE restored_at IS NULL',
    )) as { total: number }[];
    return {
      data: rows.map(({ object_url, current_url, ...row }) => ({
        ...row,
        has_current: !!current_url,
        allowed: row.allowed && current_url !== object_url,
      })),
      meta: { limit, offset, total: count.total },
    };
  }

  private async entry(manager: EntityManager, id: string, revision: string) {
    const [entry] = (await manager.query(details + ' AND r.id=$1', [
      id,
    ])) as Entry[];
    if (!entry || entry.revision !== revision) versionConflict();
    return entry;
  }

  private async available(id: string, revision: string) {
    const entry = await this.entry(this.db.manager, id, revision);
    const name = entry.object_url.split('/').at(-1)!;
    const mime = [...fileExtensions].find(([, ext]) =>
      name.toLowerCase().endsWith(ext),
    )?.[0];
    if (
      !mime ||
      !/^[\w-][\w.-]*$/.test(name) ||
      entry.object_url !== '/api/v1/files/' + entry.folder + '/' + name ||
      !(await this.storage.hasFile(entry.folder as FileFolder, name))
    )
      throw new NotFoundException('Document unavailable');
    return { entry, name, mime };
  }

  async copy(id: string, revision: string) {
    const { entry, name, mime } = await this.available(id, revision);
    return {
      stream: await this.storage.open(entry.folder as FileFolder, name),
      mime,
    };
  }

  async restore(id: string, revision: string, replace: boolean, actor: string) {
    const { entry } = await this.available(id, revision);
    const { folder, source_id: source } = entry;
    const [table, column] = sources[folder];
    await this.db.transaction(async (manager) => {
      await manager.query(
        'SELECT id FROM retired_documents WHERE id=$1 FOR UPDATE',
        [id],
      );
      if (folder === 'supports')
        await manager.query(
          'SELECT id FROM projects WHERE id=(SELECT project_id FROM project_supports WHERE id=$1) FOR UPDATE',
          [source],
        );
      if (folder === 'invoices')
        await manager.query(
          'SELECT id FROM projects WHERE id=(SELECT project_id FROM invoices WHERE id=$1) FOR UPDATE',
          [source],
        );
      await manager.query(
        'SELECT id FROM ' + table + ' WHERE id=$1 FOR UPDATE',
        [source],
      );
      const current = await this.entry(manager, id, revision);
      if (
        !current.allowed ||
        current.current_url === current.object_url ||
        !!current.current_url !== replace
      )
        throw new ConflictException(
          'Only a separate copy is available or replacement was not confirmed',
        );
      const bump = folder === 'debts' ? '' : ',version=version+1';
      await manager.query(
        'UPDATE ' +
          table +
          ' SET ' +
          column +
          '=$1,updated_at=now()' +
          bump +
          ' WHERE id=$2',
        [current.object_url, source],
      );
      await retireDocument(
        manager,
        folder as FileFolder,
        source,
        current.current_url,
        actor,
      );
      await manager.query(
        'UPDATE retired_documents SET restored_at=clock_timestamp(),restored_by=$1 WHERE id=$2',
        [actor, id],
      );
    });
    return { restored: true };
  }
}

import { ProjectSupport } from './project-support.entity';
import type { ProjectSupportDto } from './project-support.dto';
import { duplicate } from '../common/utils/creation';
import { identicalPdf } from './helpers/document-state';
import { retireDocument } from './retire-document';
import { hasPdfSignature } from './helpers/pdf';
import { ProjectOrder } from '../projects/entities/project-order.entity';
import { OrderDto } from '../projects/dto/order.dto';
import { ProjectStatus } from '../projects/enums/projects-status.enum';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { basename, extname } from 'path';
import { EntityManager, Repository } from 'typeorm';
import {
  checkVersion,
  versionConflict,
  checkVersionedWrite,
  parseExpectedVersion,
} from '../common/utils/version.util';
import { Debt } from '../debts/entities/debt.entity';
import { Invoice } from '../invoices/entities/invoice.entity';
import { PurchaseDocument } from '../materials/entities/purchase-document.entity';
import { Project } from '../projects/entities/project.entity';
import { DocumentStorage } from './document-storage';
import { FileFolder } from './enums/file-folder.enum';
import { fileNamer } from './helpers/file-namer.helper';

@Injectable()
export class FilesService {
  constructor(
    private readonly storage: DocumentStorage,
    @InjectRepository(ProjectOrder)
    private readonly orders: Repository<ProjectOrder>,
    @InjectRepository(Project)
    private readonly projectRepository: Repository<Project>,
    @InjectRepository(Invoice)
    private readonly invoiceRepository: Repository<Invoice>,
    @InjectRepository(PurchaseDocument)
    private readonly purchaseDocumentRepository: Repository<PurchaseDocument>,
    @InjectRepository(Debt)
    private readonly debtRepository: Repository<Debt>,
  ) {}

  async supports(id: string) {
    if (!(await this.projectRepository.existsBy({ id })))
      throw new NotFoundException('Project not found');
    return this.projectRepository.manager.query(
      'SELECT s.*, u.full_name AS actor_name FROM project_supports s LEFT JOIN users u ON u.id=s.actor_id WHERE s.project_id=$1 ORDER BY s.created_at DESC,s.id DESC',
      [id],
    ) as Promise<ProjectSupport[]>;
  }

  async addSupport(
    id: string,
    version: unknown,
    data: ProjectSupportDto,
    file: Express.Multer.File,
    actor: string,
  ) {
    const expected = parseExpectedVersion(version);
    if (
      !file ||
      file.mimetype !== 'application/pdf' ||
      !hasPdfSignature(file.buffer)
    )
      throw new BadRequestException('Project support PDF required');
    const project = await this.projectRepository.findOneBy({ id });
    if (!project) throw new NotFoundException('Project not found');
    checkVersion(project.version, expected);
    const folder = FileFolder.SUPPORTS;
    const reference = data.reference?.trim();
    for (const row of await this.projectRepository.manager.findBy(
      ProjectSupport,
      { project_id: id, kind: data.kind },
    )) {
      if (
        (row.reference ?? null) === (reference ?? null) &&
        (row.date ?? null) === (data.date ?? null) &&
        (await identicalPdf(this.storage, folder, row.pdf_path, file.buffer))
      )
        return Object.assign(row, { project_version: expected });
    }
    const name = fileNamer(file.mimetype);
    await this.storage.put(folder, name, file.buffer, file.mimetype);
    let committing = false;
    try {
      return await this.projectRepository.manager.transaction(
        async (manager) => {
          checkVersionedWrite(
            await manager.update(
              Project,
              { id, version: expected },
              { version: expected + 1 },
            ),
          );
          const support = await manager.save(
            ProjectSupport,
            manager.create(ProjectSupport, {
              project_id: id,
              kind: data.kind,
              reference,
              date: data.date,
              actor_id: actor,
              pdf_path: '/api/v1/files/supports/' + name,
            }),
          );
          committing = true;
          return Object.assign(support, { project_version: expected + 1 });
        },
      );
    } catch (error) {
      if (!committing) await this.storage.discardRejected?.(folder, name);
      throw error;
    }
  }

  async attachOrder(id: string, data: OrderDto, file: Express.Multer.File) {
    if (
      !file ||
      file.mimetype !== 'application/pdf' ||
      !this.hasValidMagicBytes(file.buffer, file.mimetype)
    )
      throw new BadRequestException('Order PDF required');
    const number = data.number.trim();
    if (!(await this.projectRepository.existsBy({ id })))
      throw new NotFoundException('Project not found');
    const name = fileNamer(file.mimetype);
    const folder = FileFolder.ORDERS;
    const pdf_path = '/api/v1/files/orders/' + name;
    let uploaded = false,
      committing = false;
    try {
      return await this.orders.manager.transaction(async (manager) => {
        // Avoid sending a second object to storage when the same OC is submitted concurrently.
        await manager.query(
          'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
          ['oc:' + id.toLowerCase() + ':' + number],
        );
        const orders = manager.getRepository(ProjectOrder);
        const existing = await orders.findOneBy({ project: { id }, number });
        if (existing) throw duplicate('Duplicate order', existing);
        await this.storage.put(folder, name, file.buffer, file.mimetype);
        uploaded = true;
        const row = await orders.save(
          orders.create({ number, date: data.date, project: { id }, pdf_path }),
        );
        committing = true;
        return row;
      });
    } catch (error) {
      if (uploaded && !committing)
        await this.storage.discardRejected?.(folder, name);
      if ((error as { code?: string }).code === '23505') {
        const row = await this.orders.findOneBy({ project: { id }, number });
        if (row) throw duplicate('Duplicate order', row);
        throw new ConflictException('Duplicate order');
      }
      throw error;
    }
  }

  async attachDocument(
    folder: FileFolder,
    entityId: string,
    file: Express.Multer.File,
    versionInput: unknown,
    actor: string,
  ) {
    if (folder === FileFolder.ORDERS)
      throw new BadRequestException('Order metadata required');
    if (!file) {
      throw new BadRequestException('Make sure that the file is uploaded');
    }

    if (!this.hasValidMagicBytes(file.buffer, file.mimetype)) {
      throw new BadRequestException(
        'File signature does not match a valid PDF, JPG, PNG, or WEBP file',
      );
    }
    const name = fileNamer(file.mimetype);
    const url = `/api/v1/files/${folder}/${name}`;
    const { entity, version, write, current } = await this.prepareAttachment(
      folder,
      entityId,
      url,
      versionInput,
    );
    if (
      file.mimetype === 'application/pdf' &&
      current &&
      (await identicalPdf(this.storage, folder, current, file.buffer))
    ) {
      // Recheck the version after reading the object, without generating a new change event.
      const latest = await this.prepareAttachment(
        folder,
        entityId,
        url,
        versionInput,
      );
      if (latest.current !== current) versionConflict();
      return {
        entity,
        id: entityId,
        file_name: basename(current),
        url: current,
        version: version === undefined ? undefined : version - 1,
      };
    }
    let committing = false;
    await this.storage.put(folder, name, file.buffer, file.mimetype);
    try {
      await this.projectRepository.manager.transaction(async (manager) => {
        const previous = await write(manager);
        await retireDocument(manager, folder, entityId, previous, actor);
        committing = true;
      });
      return { entity, id: entityId, file_name: name, url, version };
    } catch (error) {
      if (!committing) await this.storage.discardRejected?.(folder, name);
      throw error;
    }
  }

  // Reject invalid targets before uploading. The conditional UPDATE checks again
  // after storage succeeds, without holding a DB transaction during an upload.
  private async prepareAttachment(
    folder: FileFolder,
    id: string,
    url: string,
    versionInput: unknown,
  ) {
    if (folder === FileFolder.DEBTS) {
      const currentDebt = await this.debtRepository.findOneBy({ id });
      if (!currentDebt)
        throw new NotFoundException(`debt with id "${id}" not found`);
      return {
        entity: 'debt',
        current: currentDebt.receipt_path,
        version: undefined,
        write: async (manager: EntityManager) => {
          const debt = await manager.findOne(Debt, {
            where: { id },
            lock: { mode: 'pessimistic_write' },
          });
          if (!debt) throw new NotFoundException('Debt not found');
          await manager.update(Debt, id, { receipt_path: url });
          return debt.receipt_path;
        },
      };
    }

    const expected = parseExpectedVersion(versionInput);
    const version = expected + 1;
    const condition = { id, version: expected };
    if (folder === FileFolder.SUPPORTS) {
      if (!url.endsWith('.pdf'))
        throw new BadRequestException('Project support PDF required');
      const current = await this.projectRepository.manager.findOneBy(
        ProjectSupport,
        { id },
      );
      if (!current) throw new NotFoundException('Project support not found');
      checkVersion(current.version, expected);
      return {
        entity: 'project_support',
        current: current.pdf_path,
        version,
        write: async (manager: EntityManager) => {
          checkVersionedWrite(
            await manager.update(ProjectSupport, condition, {
              pdf_path: url,
              version,
            }),
          );
          return current.pdf_path;
        },
      };
    }
    const purchase = folder === FileFolder.PURCHASES;
    const project = folder === FileFolder.PROJECTS;
    const pdfRepository = project
      ? this.projectRepository
      : this.invoiceRepository;
    const entity = purchase
      ? 'purchase_document'
      : project
        ? 'project'
        : 'invoice';
    const repository = purchase
      ? this.purchaseDocumentRepository
      : pdfRepository;
    const record = await repository.findOneBy({ id });
    if (!record)
      throw new NotFoundException(`${entity} with id "${id}" not found`);
    checkVersion(record.version, expected);
    const write = async (manager: EntityManager) => {
      if (folder === FileFolder.INVOICES && !url.endsWith('.pdf')) {
        const invoice = await manager.findOneOrFail(Invoice, {
          where: { id },
          relations: { project: true },
        });
        const owner = await manager.findOneOrFail(Project, {
          where: { id: invoice.project.id },
          lock: { mode: 'pessimistic_write' },
        });
        if (owner.status === ProjectStatus.PAID)
          throw new BadRequestException('Paid project requires PDF');
      }
      if (record instanceof PurchaseDocument) {
        checkVersionedWrite(
          await manager.update(PurchaseDocument, condition, {
            receipt_path: url,
            version,
          }),
        );
        return record.receipt_path;
      }
      const result = project
        ? await manager.update(Project, condition, { pdf_path: url, version })
        : await manager.update(Invoice, condition, { pdf_path: url, version });
      checkVersionedWrite(result);
      return record.pdf_path;
    };
    return {
      entity,
      version,
      write,
      current:
        record instanceof PurchaseDocument
          ? record.receipt_path
          : record.pdf_path,
    };
  }

  private async hasReference(folder: FileFolder, url: string) {
    switch (folder) {
      case FileFolder.SUPPORTS:
        return this.projectRepository.manager.existsBy(ProjectSupport, {
          pdf_path: url,
        });
      case FileFolder.ORDERS:
        return this.orders.existsBy({ pdf_path: url });
      case FileFolder.PROJECTS:
        if (url.startsWith('/api/v1/files/projects/agreement-'))
          return (
            (
              await this.projectRepository.query(
                'SELECT 1 FROM project_commercial_decisions WHERE pdf_path=$1',
                [url],
              )
            ).length > 0
          );
        return this.projectRepository.existsBy({ pdf_path: url });
      case FileFolder.INVOICES:
        return this.invoiceRepository.existsBy({ pdf_path: url });
      case FileFolder.PURCHASES:
        return this.purchaseDocumentRepository.existsBy({ receipt_path: url });
      case FileFolder.DEBTS:
        return this.debtRepository.existsBy({ receipt_path: url });
    }
  }

  async getFileStream(folder: FileFolder, rawFileName: string) {
    const safeFileName = basename(rawFileName);

    if (
      safeFileName !== rawFileName ||
      !/^[\w.-]+$/.test(safeFileName) ||
      !(await this.hasReference(
        folder,
        `/api/v1/files/${folder}/${safeFileName}`,
      ))
    ) {
      throw new NotFoundException('File not found');
    }

    return {
      stream: await this.storage.open(folder, safeFileName),
      mimeType: this.resolveMimeType(safeFileName),
      fileName: safeFileName,
    };
  }

  private hasValidMagicBytes(buffer: Buffer, mimeType: string): boolean {
    const bytesRead = buffer.length;
    if (bytesRead < 4) return false;

    if (mimeType === 'application/pdf') {
      return hasPdfSignature(buffer);
    }

    if (mimeType === 'image/jpeg') {
      return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    }

    if (mimeType === 'image/png') {
      return (
        bytesRead >= 8 &&
        buffer[0] === 0x89 &&
        buffer[1] === 0x50 &&
        buffer[2] === 0x4e &&
        buffer[3] === 0x47 &&
        buffer[4] === 0x0d &&
        buffer[5] === 0x0a &&
        buffer[6] === 0x1a &&
        buffer[7] === 0x0a
      );
    }

    if (mimeType === 'image/webp') {
      return (
        bytesRead >= 12 &&
        buffer[0] === 0x52 &&
        buffer[1] === 0x49 &&
        buffer[2] === 0x46 &&
        buffer[3] === 0x46 &&
        buffer[8] === 0x57 &&
        buffer[9] === 0x45 &&
        buffer[10] === 0x42 &&
        buffer[11] === 0x50
      );
    }

    return false;
  }

  private resolveMimeType(fileName: string): string {
    const ext = extname(fileName).toLowerCase();
    switch (ext) {
      case '.pdf':
        return 'application/pdf';
      case '.jpg':
      case '.jpeg':
        return 'image/jpeg';
      case '.png':
        return 'image/png';
      case '.webp':
        return 'image/webp';
      default:
        return 'application/octet-stream';
    }
  }
}

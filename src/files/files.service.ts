import { retireDocument } from './retire-document';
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
    if (await this.orders.existsBy({ project: { id }, number }))
      throw new ConflictException('Duplicate order');
    const name = fileNamer(file.mimetype);
    const folder = FileFolder.ORDERS;
    const pdf_path = '/api/v1/files/orders/' + name;
    await this.storage.put(folder, name, file.buffer, file.mimetype);
    try {
      return await this.orders.save(
        this.orders.create({
          number,
          date: data.date,
          project: { id },
          pdf_path,
        }),
      );
    } catch (error) {
      await this.storage.discardRejected?.(folder, name);
      if ((error as { code?: string }).code === '23505')
        throw new ConflictException('Duplicate order');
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
    const { entity, version, write } = await this.prepareAttachment(
      folder,
      entityId,
      url,
      versionInput,
    );
    await this.storage.put(folder, name, file.buffer, file.mimetype);
    try {
      await this.projectRepository.manager.transaction(async (manager) => {
        const previous = await write(manager);
        await retireDocument(manager, folder, entityId, previous, actor);
      });
      return { entity, id: entityId, file_name: name, url, version };
    } catch (error) {
      await this.storage.discardRejected?.(folder, name);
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
      if (!(await this.debtRepository.existsBy({ id })))
        throw new NotFoundException(`debt with id "${id}" not found`);
      return {
        entity: 'debt',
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
    return { entity, version, write };
  }

  private hasReference(folder: FileFolder, url: string) {
    switch (folder) {
      case FileFolder.ORDERS:
        return this.orders.existsBy({ pdf_path: url });
      case FileFolder.PROJECTS:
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
      return (
        buffer.subarray(0, 5).toString('ascii') === '%PDF-' &&
        buffer.subarray(-2048).includes('%%EOF')
      );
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

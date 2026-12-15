import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { basename, extname } from 'path';
import { Repository } from 'typeorm';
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
    @InjectRepository(Project)
    private readonly projectRepository: Repository<Project>,
    @InjectRepository(Invoice)
    private readonly invoiceRepository: Repository<Invoice>,
    @InjectRepository(PurchaseDocument)
    private readonly purchaseDocumentRepository: Repository<PurchaseDocument>,
    @InjectRepository(Debt)
    private readonly debtRepository: Repository<Debt>,
  ) {}

  async attachDocument(
    folder: FileFolder,
    entityId: string,
    file: Express.Multer.File,
    versionInput: unknown,
  ) {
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
      const result = await write();
      if (version !== undefined) checkVersionedWrite(result);
      else if (!result.affected)
        throw new NotFoundException(`debt with id "${entityId}" not found`);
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
        write: () => this.debtRepository.update(id, { receipt_path: url }),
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
    const write = () =>
      purchase
        ? this.purchaseDocumentRepository.update(condition, {
            receipt_path: url,
            version,
          })
        : pdfRepository.update(condition, { pdf_path: url, version });
    return { entity, version, write };
  }

  private hasReference(folder: FileFolder, url: string) {
    switch (folder) {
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
        buffer[0] === 0x25 &&
        buffer[1] === 0x50 &&
        buffer[2] === 0x44 &&
        buffer[3] === 0x46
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

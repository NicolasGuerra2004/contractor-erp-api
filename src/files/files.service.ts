import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  closeSync,
  createReadStream,
  existsSync,
  openSync,
  readSync,
  unlinkSync,
} from 'fs';
import { basename, extname, join } from 'path';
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
import { FileFolder } from './enums/file-folder.enum';

@Injectable()
export class FilesService {
  private readonly logger = new Logger('FilesService');
  private readonly baseUploadPath = join(process.cwd(), 'static', 'uploads');

  constructor(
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

    const publicRoute = `/api/v1/files/${folder}/${file.filename}`;
    try {
      const savedFilePath = join(this.baseUploadPath, folder, file.filename);
      if (!this.hasValidMagicBytes(savedFilePath, file.mimetype)) {
        throw new BadRequestException(
          'File signature does not match a valid PDF, JPG, PNG, or WEBP file',
        );
      }

      const { entity, version } = await this.updateDocumentPath(
        folder,
        entityId,
        publicRoute,
        versionInput,
      );
      return {
        entity,
        id: entityId,
        file_name: file.filename,
        url: publicRoute,
        version,
      };
    } catch (error) {
      this.deletePhysicalFile(folder, file.filename);
      throw error;
    }
  }

  private async updateDocumentPath(
    folder: FileFolder,
    id: string,
    url: string,
    versionInput: unknown,
  ) {
    if (folder === FileFolder.DEBTS) {
      const result = await this.debtRepository.update(id, {
        receipt_path: url,
      });
      if (!result.affected)
        throw new NotFoundException(`debt with id "${id}" not found`);
      return { entity: 'debt' };
    }

    // Validate inside the upload's cleanup scope since Multer has already written the file.
    const expected = parseExpectedVersion(versionInput);
    const version = expected + 1;
    if (folder === FileFolder.PROJECTS || folder === FileFolder.INVOICES) {
      const isProject = folder === FileFolder.PROJECTS;
      const entity = isProject ? 'project' : 'invoice';
      const repository = isProject
        ? this.projectRepository
        : this.invoiceRepository;
      const record = await repository.findOneBy({ id });
      if (!record)
        throw new NotFoundException(`${entity} with id "${id}" not found`);
      checkVersion(record.version, expected);
      const result = await repository.update(
        { id, version: expected },
        { pdf_path: url, version },
      );
      checkVersionedWrite(result);
      return { entity, version };
    }

    const entity = 'purchase_document';
    const repository = this.purchaseDocumentRepository;
    const record = await repository.findOneBy({ id });
    if (!record)
      throw new NotFoundException(`${entity} with id "${id}" not found`);
    checkVersion(record.version, expected);
    const result = await repository.update(
      { id, version: expected },
      { receipt_path: url, version },
    );
    checkVersionedWrite(result);
    return { entity, version };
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
    const fullPath = join(this.baseUploadPath, folder, safeFileName);

    if (
      safeFileName !== rawFileName ||
      !/^[\w.-]+$/.test(safeFileName) ||
      !(await this.hasReference(
        folder,
        `/api/v1/files/${folder}/${safeFileName}`,
      )) ||
      !existsSync(fullPath)
    ) {
      throw new NotFoundException('File not found');
    }

    return {
      stream: createReadStream(fullPath),
      mimeType: this.resolveMimeType(safeFileName),
      fileName: safeFileName,
    };
  }

  private hasValidMagicBytes(filePath: string, mimeType: string): boolean {
    if (!existsSync(filePath)) return false;

    const fd = openSync(filePath, 'r');
    const buffer = Buffer.alloc(12);
    let bytesRead = 0;

    try {
      bytesRead = readSync(fd, buffer, 0, 12, 0);
    } finally {
      closeSync(fd);
    }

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

  private deletePhysicalFile(folder: FileFolder, fileName: string) {
    const targetPath = join(this.baseUploadPath, folder, basename(fileName));
    if (existsSync(targetPath)) {
      try {
        unlinkSync(targetPath);
      } catch {
        this.logger.warn('Could not remove a rejected upload');
      }
    }
  }
}

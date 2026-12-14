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
import { Debt } from '../debts/entities/debt.entity';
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
    @InjectRepository(PurchaseDocument)
    private readonly purchaseDocumentRepository: Repository<PurchaseDocument>,
    @InjectRepository(Debt)
    private readonly debtRepository: Repository<Debt>,
  ) {}

  async attachDocument(
    folder: FileFolder,
    entityId: string,
    file: Express.Multer.File,
  ) {
    if (!file) {
      throw new BadRequestException('Make sure that the file is uploaded');
    }

    const savedFilePath = join(this.baseUploadPath, folder, file.filename);
    if (!this.hasValidMagicBytes(savedFilePath, file.mimetype)) {
      this.deletePhysicalFile(folder, file.filename);
      throw new BadRequestException(
        'File signature does not match a valid PDF, JPG, PNG, or WEBP file',
      );
    }

    const publicRoute = `/api/v1/files/${folder}/${file.filename}`;

    try {
      if (folder === FileFolder.PROJECTS) {
        const project = await this.projectRepository.findOneBy({ id: entityId });
        if (!project) {
          this.deletePhysicalFile(folder, file.filename);
          throw new NotFoundException(`Project with id "${entityId}" not found`);
        }

        const previousPath = project.pdf_path;
        project.pdf_path = publicRoute;
        await this.projectRepository.save(project);
        this.cleanupOldRoute(previousPath);

        return {
          entity: 'project',
          id: project.id,
          file_name: file.filename,
          url: publicRoute,
        };
      }

      if (folder === FileFolder.PURCHASES) {
        const document = await this.purchaseDocumentRepository.findOneBy({
          id: entityId,
        });
        if (!document) {
          this.deletePhysicalFile(folder, file.filename);
          throw new NotFoundException(
            `Purchase document with id "${entityId}" not found`,
          );
        }

        const previousPath = document.receipt_path;
        document.receipt_path = publicRoute;
        await this.purchaseDocumentRepository.save(document);
        this.cleanupOldRoute(previousPath);

        return {
          entity: 'purchase_document',
          id: document.id,
          file_name: file.filename,
          url: publicRoute,
        };
      }

      const debt = await this.debtRepository.findOneBy({ id: entityId });
      if (!debt) {
        this.deletePhysicalFile(folder, file.filename);
        throw new NotFoundException(`Debt with id "${entityId}" not found`);
      }

      const previousPath = debt.receipt_path;
      debt.receipt_path = publicRoute;
      await this.debtRepository.save(debt);
      this.cleanupOldRoute(previousPath);

      return {
        entity: 'debt',
        id: debt.id,
        file_name: file.filename,
        url: publicRoute,
      };
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      this.deletePhysicalFile(folder, file.filename);
      throw error;
    }
  }

  getFileStream(folder: FileFolder, rawFileName: string) {
    const safeFileName = basename(rawFileName);
    const fullPath = join(this.baseUploadPath, folder, safeFileName);

    if (!existsSync(fullPath)) {
      throw new NotFoundException(`File "${safeFileName}" not found`);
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

  private cleanupOldRoute(oldRoute?: string) {
    if (!oldRoute) return;
    const parts = oldRoute.split('/');
    const fileName = parts[parts.length - 1];
    const folder = parts[parts.length - 2] as FileFolder;

    if (Object.values(FileFolder).includes(folder) && fileName) {
      this.deletePhysicalFile(folder, fileName);
    }
  }

  private deletePhysicalFile(folder: FileFolder, fileName: string) {
    const targetPath = join(this.baseUploadPath, folder, basename(fileName));
    if (existsSync(targetPath)) {
      try {
        unlinkSync(targetPath);
      } catch (error) {
        this.logger.warn(`Could not delete file ${targetPath}: ${String(error)}`);
      }
    }
  }
}
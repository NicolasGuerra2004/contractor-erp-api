import {
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  mkdir,
  open,
  readdir,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { FileFolder } from './enums/file-folder.enum';

export interface StoredFile {
  name: string;
  size: number;
  mtime: Date;
  etag?: string;
}

export abstract class DocumentStorage {
  abstract put(
    folder: FileFolder,
    name: string,
    bytes: Buffer,
    mime: string,
  ): Promise<void>;
  abstract hasFile(folder: FileFolder, name: string): Promise<boolean>;
  abstract open(folder: FileFolder, name: string): Promise<Readable>;
  abstract list(folder: FileFolder): AsyncIterable<StoredFile>;
  // Only for a newly created file whose association was rejected.
  discardRejected?(folder: FileFolder, name: string): Promise<void>;
}

export class LocalDocumentStorage extends DocumentStorage {
  constructor(
    private readonly root = join(process.cwd(), 'static', 'uploads'),
  ) {
    super();
  }

  async put(folder: FileFolder, name: string, bytes: Buffer) {
    const directory = join(this.root, folder);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, name), bytes, { flag: 'wx' });
  }

  async hasFile(folder: FileFolder, name: string) {
    try {
      const file = await stat(join(this.root, folder, name));
      return file.isFile() && file.size > 0;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw new ServiceUnavailableException('Document storage unavailable');
    }
  }

  async open(folder: FileFolder, name: string) {
    try {
      const file = await open(join(this.root, folder, name), 'r');
      return file.createReadStream();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        throw new NotFoundException('File not found');
      throw error;
    }
  }

  async discardRejected(folder: FileFolder, name: string) {
    try {
      await unlink(join(this.root, folder, name));
    } catch {
      Logger.warn('Could not remove a rejected upload', 'LocalDocumentStorage');
    }
  }

  async *list(folder: FileFolder) {
    const directory = join(this.root, folder);
    const entries = await readdir(directory, { withFileTypes: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return [];
        throw error;
      },
    );
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const { size, mtime } = await stat(join(directory, entry.name));
      yield { name: entry.name, size, mtime };
    }
  }
}

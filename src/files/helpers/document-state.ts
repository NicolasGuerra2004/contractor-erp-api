import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { DocumentStorage } from '../document-storage';
import { FileFolder } from '../enums/file-folder.enum';

export function documentName(folder: FileFolder, url?: string | null) {
  const name = url?.split('/').at(-1);
  return name &&
    /^[\w-][\w.-]*$/.test(name) &&
    url === '/api/v1/files/' + folder + '/' + name
    ? name
    : undefined;
}

export async function documentState(
  storage: DocumentStorage,
  folder: FileFolder,
  url?: string | null,
) {
  if (!url) return 'NOT_ATTACHED';
  const name = documentName(folder, url);
  if (!name || !name.toLowerCase().endsWith('.pdf')) return 'INVALID_PDF';
  try {
    return (await storage.hasFile(folder, name)) ? 'AVAILABLE' : 'MISSING';
  } catch (error) {
    if (error instanceof NotFoundException) return 'MISSING';
    if (error instanceof ServiceUnavailableException) return 'UNAVAILABLE';
    throw error;
  }
}

// Compare the current private object, including historical PDFs with no stored digest.
export async function identicalPdf(
  storage: DocumentStorage,
  folder: FileFolder,
  url: string | undefined | null,
  bytes: Buffer,
) {
  const name = documentName(folder, url);
  if (!name?.toLowerCase().endsWith('.pdf')) return false;
  try {
    const stream = await storage.open(folder, name);
    let offset = 0;
    for await (const part of stream) {
      const chunk = Buffer.from(part);
      if (!bytes.subarray(offset, offset + chunk.length).equals(chunk))
        return false;
      offset += chunk.length;
    }
    return offset === bytes.length;
  } catch (error) {
    if (error instanceof NotFoundException) return false;
    throw new ServiceUnavailableException('Document storage unavailable');
  }
}

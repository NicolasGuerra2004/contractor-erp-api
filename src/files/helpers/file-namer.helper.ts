import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'crypto';

export const fileExtensions = new Map([
  ['application/pdf', '.pdf'],
  ['image/jpeg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
]);

export function fileNamer(mimeType: string) {
  const extension = fileExtensions.get(mimeType);
  if (!extension) throw new BadRequestException('Unsupported file type');
  return `${randomUUID()}${extension}`;
}

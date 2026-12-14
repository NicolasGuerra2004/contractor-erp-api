import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Request } from 'express';

export const fileExtensions = new Map([
  ['application/pdf', '.pdf'],
  ['image/jpeg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
]);

export const fileNamer = (
  _req: Request,
  file: Express.Multer.File,
  callback: (error: Error | null, filename: string) => void,
) => {
  const extension = fileExtensions.get(file.mimetype);
  if (!extension) {
    return callback(new BadRequestException('Unsupported file type'), '');
  }
  const uniqueName = `${randomUUID()}${extension}`;
  callback(null, uniqueName);
};

import { randomUUID } from 'crypto';
import { Request } from 'express';
import { extname } from 'path';

export const fileNamer = (
  _req: Request,
  file: Express.Multer.File,
  callback: (error: Error | null, filename: string) => void,
) => {
  const extension = extname(file.originalname).toLowerCase() || '.pdf';
  const uniqueName = `${randomUUID()}${extension}`;
  callback(null, uniqueName);
};
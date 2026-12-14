import { BadRequestException } from '@nestjs/common';
import { Request } from 'express';
import { fileExtensions } from './file-namer.helper';

export const fileFilter = (
  _req: Request,
  file: Express.Multer.File,
  callback: (error: Error | null, acceptFile: boolean) => void,
) => {
  if (!file) {
    return callback(new BadRequestException('File is empty'), false);
  }

  if (!fileExtensions.has(file.mimetype)) {
    return callback(
      new BadRequestException(
        'Invalid file type. Allowed formats: PDF, JPG, PNG, WEBP',
      ),
      false,
    );
  }

  callback(null, true);
};

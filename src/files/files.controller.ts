import {
  BadRequestException,
  Controller,
  Get,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { FileInterceptor } from '@nestjs/platform-express';
import { isEnum, isUUID } from 'class-validator';
import type { Response } from 'express';
import { mkdir } from 'fs';
import { diskStorage } from 'multer';
import { join } from 'path';
import { Auth } from '../auth/decorators/auth.decorator';
import { FileFolder } from './enums/file-folder.enum';
import { FilesService } from './files.service';
import { fileFilter } from './helpers/file-filter.helper';
import { fileNamer } from './helpers/file-namer.helper';

@Controller('files')
@Auth()
@ApiTags('Files')
@ApiBearerAuth()
export class FilesController {
  constructor(private readonly filesService: FilesService) {}

  @Post(':folder/:id')
  @ApiOperation({ summary: 'Upload a document' })
  @ApiQuery({
    name: 'expected_version',
    required: false,
    type: Number,
    description: 'Required for projects, invoices and purchases',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: {
          type: 'string',
          format: 'binary',
        },
      },
      required: ['file'],
    },
  })
  @UseInterceptors(
    FileInterceptor('file', {
      fileFilter,
      limits: {
        fileSize: 10 * 1024 * 1024,
        files: 1,
      },
      storage: diskStorage({
        destination: (req, _file, callback) => {
          const { folder, id } = req.params;
          if (
            typeof folder !== 'string' ||
            !isEnum(folder, FileFolder) ||
            !isUUID(id)
          ) {
            return callback(
              new BadRequestException('Invalid upload folder or entity ID'),
              '',
            );
          }
          const uploadDir = join(process.cwd(), 'static', 'uploads', folder);
          mkdir(uploadDir, { recursive: true }, (error) =>
            callback(error, uploadDir),
          );
        },
        filename: fileNamer,
      }),
    }),
  )
  uploadDocument(
    @Param('folder', new ParseEnumPipe(FileFolder)) folder: FileFolder,
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: Express.Multer.File,
    @Query('expected_version') version: unknown,
  ) {
    return this.filesService.attachDocument(folder, id, file, version);
  }

  @Get(':folder/:fileName')
  @ApiOperation({ summary: 'Download a document' })
  async downloadDocument(
    @Param('folder', new ParseEnumPipe(FileFolder)) folder: FileFolder,
    @Param('fileName') fileName: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const {
      stream,
      mimeType,
      fileName: safeName,
    } = await this.filesService.getFileStream(folder, fileName);

    res.set({
      'Content-Type': mimeType,
      'Content-Disposition': `inline; filename="${safeName}"`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    });

    return new StreamableFile(stream);
  }
}

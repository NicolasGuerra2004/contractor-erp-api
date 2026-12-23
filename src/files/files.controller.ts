import { GetUser } from '../auth/decorators/get-user.decorator';
import { ProjectSupportDto } from './project-support.dto';
import { OrderDto } from '../projects/dto/order.dto';
import {
  Body,
  Controller,
  Get,
  Logger,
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
import type { Response } from 'express';
import { memoryStorage } from 'multer';
import { Auth } from '../auth/decorators/auth.decorator';
import { FileFolder } from './enums/file-folder.enum';
import { FilesService } from './files.service';
import { fileFilter } from './helpers/file-filter.helper';

@Controller('files')
@Auth()
@ApiTags('Files')
@ApiBearerAuth()
export class FilesController {
  constructor(private readonly filesService: FilesService) {}

  @Get('projects/:id/supports')
  supports(@Param('id', ParseUUIDPipe) id: string) {
    return this.filesService.supports(id);
  }

  @Post('projects/:id/supports')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', {
      fileFilter,
      limits: {
        fileSize: 10 * 1024 * 1024,
        files: 1,
        fields: 3,
        fieldSize: 512,
      },
      storage: memoryStorage(),
    }),
  )
  addSupport(
    @GetUser('id') actor: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('expected_version') version: unknown,
    @Body() data: ProjectSupportDto,
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.filesService.addSupport(id, version, data, file, actor);
  }

  @Post('orders/:id')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', {
      fileFilter,
      limits: {
        fileSize: 10 * 1024 * 1024,
        files: 1,
        fields: 2,
        fieldSize: 256,
      },
      storage: memoryStorage(),
    }),
  )
  uploadOrder(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() data: OrderDto,
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.filesService.attachOrder(id, data, file);
  }

  @Post(':folder/:id')
  @ApiOperation({ summary: 'Upload a document' })
  @ApiQuery({
    name: 'expected_version',
    required: false,
    type: Number,
    description: 'Required for projects, invoices, supports and purchases',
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
        fields: 8,
        fieldSize: 16 * 1024,
      },
      storage: memoryStorage(),
    }),
  )
  uploadDocument(
    @GetUser('id') actor: string,
    @Param('folder', new ParseEnumPipe(FileFolder)) folder: FileFolder,
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: Express.Multer.File,
    @Query('expected_version') version: unknown,
  ) {
    return this.filesService.attachDocument(folder, id, file, version, actor);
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

    return new StreamableFile(stream).setErrorLogger(() => {
      Logger.error('Document stream interrupted', 'FilesController');
    });
  }
}

import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  StreamableFile,
} from '@nestjs/common';
import { Equals, IsBoolean, Matches } from 'class-validator';
import { Auth } from '../auth/decorators/auth.decorator';
import { GetUser } from '../auth/decorators/get-user.decorator';
import { ValidRoles } from '../auth/enums/valid-roles.enum';
import { PaginationDto } from '../common/dto/pagination.dto';
import { DocumentRecoveryService } from './document-recovery.service';

class Confirmation {
  @Equals(true) confirmed: boolean;
  @Matches(/^[a-f0-9]{64}$/) revision: string;
}

class RestoreDocument extends Confirmation {
  @IsBoolean() replace: boolean;
}

@Controller('retired-documents')
@Auth(ValidRoles.ADMIN)
export class DocumentRecoveryController {
  constructor(private readonly recovery: DocumentRecoveryService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@Query() page: PaginationDto) {
    return this.recovery.list(page);
  }

  @Post(':id/copy')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async copy(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: Confirmation,
  ) {
    const { stream, mime } = await this.recovery.copy(id, body.revision);
    return new StreamableFile(stream, {
      type: mime,
      disposition: 'attachment',
    });
  }

  @Post(':id/restore')
  restore(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: RestoreDocument,
    @GetUser('id') actor: string,
  ) {
    return this.recovery.restore(id, body.revision, body.replace, actor);
  }
}

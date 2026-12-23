import { GetUser } from '../auth/decorators/get-user.decorator';
import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { parseExpectedVersion } from '../common/utils/version.util';
import { CreateInvoiceDto } from './dto/create-invoice.dto';
import { FindInvoicesDto } from './dto/find-invoices.dto';
import { UpdateInvoiceDto } from './dto/update-invoice.dto';
import { InvoiceStatus } from './enums/invoices-status.enum';
import { InvoicesService } from './invoices.service';

@Controller('invoices')
@Auth()
@ApiTags('Invoices')
@ApiBearerAuth()
export class InvoicesController {
  constructor(private readonly invoicesService: InvoicesService) {}

  @Post()
  @ApiOperation({ summary: 'Create an invoice' })
  create(
    @Body() createInvoiceDto: CreateInvoiceDto,
    @GetUser('id') actor: string,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.invoicesService.create(createInvoiceDto, { actor, key });
  }

  @Get()
  @ApiOperation({ summary: 'List invoices' })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'offset', required: false, type: Number })
  @ApiQuery({ name: 'projectId', required: false, type: String })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: InvoiceStatus,
  })
  findAll(@Query() query: FindInvoicesDto) {
    return this.invoicesService.findAll(query);
  }

  @Get('overdue')
  @ApiOperation({ summary: 'List overdue invoices' })
  findOverdue() {
    return this.invoicesService.findOverdue();
  }

  @Get(':term')
  @ApiOperation({ summary: 'Get an invoice by identifier or SII number' })
  findOne(@Param('term') term: string) {
    return this.invoicesService.findOne(term);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update an invoice' })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() updateInvoiceDto: UpdateInvoiceDto,
  ) {
    return this.invoicesService.update(id, updateInvoiceDto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete an invoice' })
  @ApiQuery({ name: 'expected_version', type: Number })
  remove(
    @GetUser('id') actor: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('expected_version') version: unknown,
  ) {
    return this.invoicesService.remove(
      id,
      parseExpectedVersion(version),
      actor,
    );
  }
}

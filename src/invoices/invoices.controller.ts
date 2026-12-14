import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { Auth } from '../auth/decorators/auth.decorator';
import { CreateInvoiceDto } from './dto/create-invoice.dto';
import { UpdateInvoiceDto } from './dto/update-invoice.dto';
import { InvoiceStatus } from './enums/invoices-status.enum';
import { InvoicesService } from './invoices.service';

@Controller('invoices')
@Auth()
export class InvoicesController {
  constructor(private readonly invoicesService: InvoicesService) {}

  @Post()
  create(@Body() createInvoiceDto: CreateInvoiceDto) {
    return this.invoicesService.create(createInvoiceDto);
  }

  @Get()
  findAll(
    @Query('projectId', new ParseUUIDPipe({ optional: true }))
    projectId?: string,
    @Query('status', new ParseEnumPipe(InvoiceStatus, { optional: true }))
    status?: InvoiceStatus,
  ) {
    return this.invoicesService.findAll(projectId, status);
  }

  @Get('overdue')
  findOverdue() {
    return this.invoicesService.findOverdue();
  }

  @Get(':term')
  findOne(@Param('term') term: string) {
    return this.invoicesService.findOne(term);
  }

  @Patch(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() updateInvoiceDto: UpdateInvoiceDto,
  ) {
    return this.invoicesService.update(id, updateInvoiceDto);
  }

  @Delete(':id')
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.invoicesService.remove(id);
  }
}
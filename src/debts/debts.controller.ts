import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseBoolPipe,
  ParseEnumPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { Auth } from '../auth/decorators/auth.decorator';
import { PaginationDto } from '../common/dto/pagination.dto';
import { DebtsService } from './debts.service';
import { CreateDebtDto } from './dto/create-debt.dto';
import { UpdateDebtDto } from './dto/update-debt.dto';
import { ServiceType } from './enums/service-type.enum';

@Controller('debts')
@Auth()
export class DebtsController {
  constructor(private readonly debtsService: DebtsService) {}

  @Post()
  create(@Body() createDebtDto: CreateDebtDto) {
    return this.debtsService.create(createDebtDto);
  }

  @Get()
  findAll(
    @Query() paginationDto: PaginationDto,
    @Query('period') period?: string,
    @Query('isPaid', new ParseBoolPipe({ optional: true })) isPaid?: boolean,
    @Query('serviceType', new ParseEnumPipe(ServiceType, { optional: true }))
    serviceType?: ServiceType,
  ) {
    return this.debtsService.findAll(paginationDto, period, isPaid, serviceType);
  }

  @Get('pending')
  findPending() {
    return this.debtsService.findPending();
  }

  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.debtsService.findOne(id);
  }

  @Patch(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() updateDebtDto: UpdateDebtDto,
  ) {
    return this.debtsService.update(id, updateDebtDto);
  }

  @Delete(':id')
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.debtsService.remove(id);
  }
}
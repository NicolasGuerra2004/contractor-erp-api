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
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { PaginationDto } from '../common/dto/pagination.dto';
import { DebtsService } from './debts.service';
import { CreateDebtDto } from './dto/create-debt.dto';
import { UpdateDebtDto } from './dto/update-debt.dto';
import { ServiceType } from './enums/service-type.enum';

@Controller('debts')
@Auth()
@ApiTags('Debts')
@ApiBearerAuth()
export class DebtsController {
  constructor(private readonly debtsService: DebtsService) {}

  @Post()
  @ApiOperation({ summary: 'Create a debt' })
  create(@Body() createDebtDto: CreateDebtDto) {
    return this.debtsService.create(createDebtDto);
  }

  @Get()
  @ApiOperation({ summary: 'List debts' })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'offset', required: false, type: Number })
  @ApiQuery({ name: 'period', required: false, type: String })
  @ApiQuery({ name: 'isPaid', required: false, type: Boolean })
  @ApiQuery({
    name: 'serviceType',
    required: false,
    enum: ServiceType,
  })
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
  @ApiOperation({ summary: 'List pending debts' })
  findPending() {
    return this.debtsService.findPending();
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a debt' })
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.debtsService.findOne(id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update a debt' })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() updateDebtDto: UpdateDebtDto,
  ) {
    return this.debtsService.update(id, updateDebtDto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a debt' })
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.debtsService.remove(id);
  }
}
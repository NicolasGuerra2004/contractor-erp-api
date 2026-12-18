import { Controller, Get, Param, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { TaxQueryDto } from './dto/tax-query.dto';
import { ReportsService } from './reports.service';

@Controller('reports')
@Auth()
@ApiTags('Reports')
@ApiBearerAuth()
export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}

  @Get('projects/:term')
  @ApiOperation({ summary: 'Get a project financial summary' })
  getProjectFinancialSummary(@Param('term') term: string) {
    return this.reportsService.getProjectFinancialSummary(term);
  }

  @Get('clients/:term')
  @ApiOperation({ summary: 'Get a client summary' })
  getClientSummary(@Param('term') term: string) {
    return this.reportsService.getClientSummary(term);
  }

  @Get('notifications')
  @ApiQuery({ name: 'accounts', required: false, enum: ['1'] })
  @ApiQuery({ name: 'details', required: false, enum: ['1'] })
  notifications(
    @Query('accounts') accounts?: string,
    @Query('details') details?: string,
  ) {
    return this.reportsService.notifications(accounts === '1', details === '1');
  }

  @Get('collections')
  @ApiOperation({ summary: 'Get the collections summary' })
  getCollectionsSummary() {
    return this.reportsService.getCollectionsSummary();
  }

  @Get('dashboard')
  @ApiOperation({
    summary: 'Get the monthly dashboard and current outstanding collections',
  })
  @ApiQuery({
    name: 'period',
    required: true,
    type: String,
    example: '2026-12',
  })
  getMonthlyDashboard(@Query() query: TaxQueryDto) {
    return this.reportsService.getMonthlyDashboard(query.period);
  }

  @Get('tax')
  @ApiOperation({ summary: 'Get the monthly tax summary' })
  @ApiQuery({ name: 'period', required: true, type: String })
  getMonthlyTaxSummary(@Query() query: TaxQueryDto) {
    return this.reportsService.getMonthlyTaxSummary(query.period);
  }
}

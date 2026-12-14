import { Controller, Get, Param, Query } from '@nestjs/common';
import { Auth } from '../auth/decorators/auth.decorator';
import { TaxQueryDto } from './dto/tax-query.dto';
import { ReportsService } from './reports.service';

@Controller('reports')
@Auth()
export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}

  @Get('projects/:term')
  getProjectFinancialSummary(@Param('term') term: string) {
    return this.reportsService.getProjectFinancialSummary(term);
  }

  @Get('clients/:term')
  getClientSummary(@Param('term') term: string) {
    return this.reportsService.getClientSummary(term);
  }

  @Get('collections')
  getCollectionsSummary() {
    return this.reportsService.getCollectionsSummary();
  }

  @Get('tax')
  getMonthlyTaxSummary(@Query() query: TaxQueryDto) {
    return this.reportsService.getMonthlyTaxSummary(query.period);
  }
}
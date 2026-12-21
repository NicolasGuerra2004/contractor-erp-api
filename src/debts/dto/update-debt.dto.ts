import { IsISO8601, ValidateIf } from 'class-validator';
import { PartialType } from '@nestjs/swagger';
import { CreateDebtDto } from './create-debt.dto';

export class UpdateDebtDto extends PartialType(CreateDebtDto, {
  skipNullProperties: false,
}) {
  @ValidateIf((_, value) => value !== undefined)
  @IsISO8601()
  expected_updated_at?: string;
}

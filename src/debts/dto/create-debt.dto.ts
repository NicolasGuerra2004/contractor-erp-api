import { IsCivilDate } from '../../common/decorators/is-civil-date.decorator';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsPositive,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { Recurrence } from '../entities/debt.entity';
import { ServiceType } from '../enums/service-type.enum';

export class CreateDebtDto {
  @ValidateIf((_, value) => value !== undefined)
  @IsEnum(Recurrence)
  recurrence?: Recurrence;

  @IsEnum(ServiceType)
  service_type: ServiceType;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  provider?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  account_number?: string | null;

  @IsString()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  period: string;

  @IsCivilDate()
  due_date: string;

  @IsOptional()
  @IsCivilDate()
  paid_at?: string | null;

  @IsInt()
  @IsPositive()
  amount: number;

  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  is_paid?: boolean;

  @IsOptional()
  @IsString()
  description?: string;
}

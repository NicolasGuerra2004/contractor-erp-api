import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDate,
  IsEnum,
  IsInt,
  IsOptional,
  IsPositive,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { ServiceType } from '../enums/service-type.enum';

export class CreateDebtDto {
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

  @Type(() => Date)
  @IsDate()
  due_date: Date;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  paid_at?: Date;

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

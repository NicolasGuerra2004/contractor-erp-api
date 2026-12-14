import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDate,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsPositive,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { ServiceType } from '../enums/service-type.enum';

export class CreateDebtDto {
  @IsEnum(ServiceType)
  service_type: ServiceType;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  provider?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  account_number?: string;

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

  @IsOptional()
  @IsBoolean()
  is_paid?: boolean;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  receipt_path?: string;
}
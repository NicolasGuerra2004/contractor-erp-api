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
} from 'class-validator';
import { ServiceType } from '../enums/service-type.enum';

export class CreateDebtDto {
  @IsEnum(ServiceType)
  service_type: ServiceType;

  @IsString()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  period: string;

  @Type(() => Date)
  @IsDate()
  due_date: Date;

  @IsInt()
  @IsPositive()
  amount: number;

  @IsOptional()
  @IsBoolean()
  is_paid?: boolean = false;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  description?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  receipt_path?: string;
}
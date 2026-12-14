import { Type } from 'class-transformer';
import {
  IsDate,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class CreateMaterialDto {
  @IsUUID()
  project_id: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(30)
  receipt_number: string;

  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(100)
  supplier?: string;

  @IsString()
  @IsNotEmpty()
  description: string;

  @Type(() => Date)
  @IsDate()
  purchase_date: Date;

  @IsInt()
  @Min(0)
  net_amount: number;

  @IsInt()
  @Min(0)
  iva_amount: number;

  @IsInt()
  @Min(0)
  total_amount: number;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  receipt_path?: string;
}
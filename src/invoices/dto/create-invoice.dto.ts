import { Type } from 'class-transformer';
import {
  IsDate,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsPositive,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { InvoiceStatus } from '../enums/invoices-status.enum';

export class CreateInvoiceDto {
  @IsUUID()
  project_id: string;

  @IsOptional()
  @IsInt()
  @IsPositive()
  sii_number?: number;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  purchase_order_number?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3)
  installment_number?: number;

  @Type(() => Date)
  @IsDate()
  issue_date: Date;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  due_date?: Date;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  paid_at?: Date;

  @IsOptional()
  @IsEnum(InvoiceStatus)
  status?: InvoiceStatus;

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
  @IsInt()
  @IsPositive()
  credit_note_number?: number;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  credit_note_date?: Date;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  credit_note_reason?: string;
}
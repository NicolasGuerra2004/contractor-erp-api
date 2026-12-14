import { Type } from 'class-transformer';
import {
  IsDate,
  IsEnum,
  IsInt,
  IsOptional,
  IsPositive,
  IsUUID,
  Max,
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
  @IsInt()
  @Min(1)
  @Max(3)
  installment_number?: number = 1;

  @Type(() => Date)
  @IsDate()
  issue_date: Date;

  @IsOptional()
  @IsEnum(InvoiceStatus)
  status?: InvoiceStatus = InvoiceStatus.PENDING;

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
}
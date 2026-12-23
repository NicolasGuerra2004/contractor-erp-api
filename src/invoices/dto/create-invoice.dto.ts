import { Type } from 'class-transformer';
import { IsCivilDate } from '../../common/decorators/is-civil-date.decorator';
import {
  IsDefined,
  IsEnum,
  IsObject,
  ValidateNested,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsPositive,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { InvoiceStatus } from '../enums/invoices-status.enum';

export class ExcessConfirmation {
  @IsUUID() project_id: string;
  @IsInt() @Min(0) budget: number;
  @IsInt() @Min(0) previous: number;
  @IsInt() @Min(0) total: number;
}

export class CreateInvoiceDto {
  @ValidateIf((_, value) => value !== undefined)
  @IsObject()
  @Type(() => ExcessConfirmation)
  @ValidateNested()
  excess_confirmation?: ExcessConfirmation;

  @IsUUID()
  project_id: string;

  @IsDefined({ message: 'Ingresa el número SII de la factura.' })
  @IsInt()
  @IsPositive()
  @Max(2147483647)
  sii_number: number;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  purchase_order_number?: string;

  @IsOptional() @IsString() @MaxLength(150) payment_method?: string;
  @IsOptional() @IsString() @MaxLength(1000) reference_text?: string;

  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(1)
  @Max(3)
  installment_number?: number;

  @IsCivilDate()
  issue_date: string;

  @ValidateIf((_, value) => value !== undefined)
  @IsCivilDate()
  due_date?: string;

  @IsOptional()
  @IsCivilDate()
  paid_at?: string;

  @ValidateIf((_, value) => value !== undefined)
  @IsEnum(InvoiceStatus)
  status?: InvoiceStatus;

  @IsInt()
  @Min(0)
  @Max(2147483647)
  net_amount: number;

  @IsInt()
  @Min(0)
  @Max(2147483647)
  iva_amount: number;

  @IsInt()
  @Min(0)
  @Max(2147483647)
  total_amount: number;

  @IsOptional()
  @IsInt()
  @IsPositive()
  credit_note_number?: number;

  @IsOptional()
  @IsCivilDate()
  credit_note_date?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  credit_note_reason?: string;
}

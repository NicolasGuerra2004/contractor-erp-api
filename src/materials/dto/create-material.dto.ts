import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsDate,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { IsChileanRut } from '../../common/decorators/is-chilean-rut.decorator';
import { PurchaseDocumentType } from '../enums/purchase-document-type.enum';
import { CreateMaterialAllocationDto } from './create-material-allocation.dto';

export class CreateMaterialDto {
  @IsOptional()
  @IsEnum(PurchaseDocumentType)
  document_type?: PurchaseDocumentType;

  @IsString()
  @IsNotEmpty()
  @MaxLength(30)
  document_number: string;

  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  supplier?: string;

  @IsOptional()
  @IsString()
  @IsChileanRut()
  supplier_rut?: string;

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

  @IsOptional()
  @IsString()
  notes?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreateMaterialAllocationDto)
  allocations: CreateMaterialAllocationDto[];
}
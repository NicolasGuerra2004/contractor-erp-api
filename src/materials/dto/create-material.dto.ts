import { IsCivilDate } from '../../common/decorators/is-civil-date.decorator';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { IsChileanRut } from '../../common/decorators/is-chilean-rut.decorator';
import { PurchaseDocumentType } from '../enums/purchase-document-type.enum';
import { CreateMaterialAllocationDto } from './create-material-allocation.dto';

export class CreateMaterialDto {
  @ValidateIf((_, value) => value !== undefined)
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
  @Matches(/^[0-9kK.\s-]+$/)
  @IsChileanRut()
  supplier_rut?: string | null;

  @IsCivilDate()
  purchase_date: string;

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
  notes?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreateMaterialAllocationDto)
  allocations: CreateMaterialAllocationDto[];
}

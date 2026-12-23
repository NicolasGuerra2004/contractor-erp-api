import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  ArrayMaxSize,
  IsArray,
  IsObject,
  IsInt,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
  IsIn,
} from 'class-validator';
import { IsChileanRut } from '../../common/decorators/is-chilean-rut.decorator';

const supplied = (_: unknown, value: unknown) => value !== undefined;
export class ReviewDto {
  @ValidateIf(supplied)
  @Matches(/^[1-9]\d{0,9}(-[1-9]\d{0,9})?$/)
  folio?: string;
  @ValidateIf(supplied)
  @IsInt()
  @Min(1)
  @Max(2147483647)
  sii_number?: number;
  @ValidateIf(supplied)
  @IsString()
  @Matches(/^[0-9. -]+[0-9kK]$/)
  @MaxLength(16)
  @IsChileanRut()
  rut?: string;
  @ValidateIf(supplied)
  @IsString()
  @Matches(/\S/)
  @MaxLength(500)
  title?: string;
  @ValidateIf(supplied)
  @IsString()
  @Matches(/\S/)
  @MaxLength(500)
  work_place?: string;
  @ValidateIf(supplied)
  @IsString()
  @Matches(/\S/)
  @MaxLength(50)
  purchase_order_number?: string;
  @ValidateIf(supplied)
  @IsInt()
  @Min(0)
  @Max(2147483647)
  project_net?: number;
  @ValidateIf(supplied)
  @IsInt()
  @Min(0)
  @Max(2555505540)
  project_total?: number;
  @ValidateIf(supplied)
  @IsInt()
  @Min(0)
  @Max(2147483647)
  invoice_net?: number;
  @ValidateIf(supplied)
  @IsInt()
  @Min(0)
  @Max(2147483647)
  invoice_total?: number;
  @ValidateIf(supplied)
  @IsIn(['HES', 'CLOSURE_REPORT'])
  support_kind?: 'HES' | 'CLOSURE_REPORT';
}

class Allocation {
  @IsUUID() project_id: string;
  @IsInt() @Min(1) @Max(2147483647) amount: number;
}
export class DistributionDto {
  @IsInt() @Min(1) @Max(2147483647) sii_number: number;
  @IsInt() @Min(1) @Max(2147483647) total_amount: number;
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(100)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => Allocation)
  allocations: Allocation[];
}

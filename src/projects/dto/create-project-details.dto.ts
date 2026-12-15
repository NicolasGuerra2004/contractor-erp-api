import {
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsString,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import { UnitType } from '../enums/projects-unity.enum';

export class CreateProjectDetailDto {
  @IsInt()
  @Min(1)
  @Max(2147483647)
  item_number: number;

  @IsString()
  @IsNotEmpty()
  description: string;

  @IsNumber()
  @Min(0.01)
  @Max(99999999.99)
  quantity: number;

  @IsInt()
  @Min(0)
  @Max(2147483647)
  unit_price: number;

  @IsInt()
  @Min(0)
  @Max(2147483647)
  total: number;

  @ValidateIf((_, value) => value !== undefined)
  @IsEnum(UnitType)
  unit?: UnitType;
}

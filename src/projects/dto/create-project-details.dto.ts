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
  item_number: number;

  @IsString()
  @IsNotEmpty()
  description: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(99999999.99)
  quantity: number;

  @IsInt()
  @Min(0)
  unit_price: number;

  @IsInt()
  @Min(0)
  total: number;

  @ValidateIf((_, value) => value !== undefined)
  @IsEnum(UnitType)
  unit?: UnitType;
}

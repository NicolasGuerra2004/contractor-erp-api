import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsBoolean,
  Matches,
  MaxLength,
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
  @Transform(({ value }) =>
    typeof value === 'number' && Number.isInteger(value)
      ? String(value)
      : value,
  )
  @Matches(/^[1-9]\d*(?:\.\d+)*$/)
  @MaxLength(50)
  item_number: string | number;

  @ValidateIf((_, v) => v !== undefined)
  @IsBoolean()
  heading?: boolean;

  @IsString()
  @IsNotEmpty()
  @Matches(/\S/)
  description: string;

  @IsNumber()
  @Min(0)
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

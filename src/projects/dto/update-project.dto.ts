import { IntersectionType, OmitType, PartialType } from '@nestjs/swagger';
import { ExpectedVersionDto } from '../../common/dto/expected-version.dto';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsNotEmpty,
  IsString,
  IsBoolean,
  ValidateIf,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { CreateProjectDto } from './create-project.dto';

class ClosureAdjustmentConfirmationDto {
  @IsInt()
  @Min(-1000)
  @Max(1000)
  amount: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason: string;
}

export class UpdateProjectDto extends IntersectionType(
  ExpectedVersionDto,
  PartialType(
    OmitType(CreateProjectDto, [
      'sheet',
      'additional_number',
      'parent_project_id',
    ] as const),
    {
      skipNullProperties: false,
    },
  ),
) {
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  work_completed_confirmation?: boolean;

  @Type(() => ClosureAdjustmentConfirmationDto)
  @ValidateNested()
  adjustment_confirmation?: ClosureAdjustmentConfirmationDto;
}

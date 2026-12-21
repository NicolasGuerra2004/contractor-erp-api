import { IntersectionType, OmitType, PartialType } from '@nestjs/swagger';
import { ExpectedVersionDto } from '../../common/dto/expected-version.dto';
import { Type } from 'class-transformer';
import {
  IsInt,
  Matches,
  IsNotEmpty,
  IsString,
  IsBoolean,
  ValidateIf,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { CLOSURE_TOLERANCE_CLP } from '../billing';
import { CreateProjectDto } from './create-project.dto';

class ClosureAdjustmentConfirmationDto {
  @IsInt()
  @Min(-CLOSURE_TOLERANCE_CLP)
  @Max(CLOSURE_TOLERANCE_CLP)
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

  @ValidateIf((_, value) => value !== undefined)
  @Matches(/^[0-9a-f]{64}$/)
  billing_revision?: string;

  @Type(() => ClosureAdjustmentConfirmationDto)
  @ValidateNested()
  adjustment_confirmation?: ClosureAdjustmentConfirmationDto;
}

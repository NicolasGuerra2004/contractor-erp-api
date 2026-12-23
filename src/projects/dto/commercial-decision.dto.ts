import { Transform, type TransformFnParams } from 'class-transformer';
import {
  Equals,
  IsIn,
  IsInt,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

// Multer supplies strings. Reject signs, decimals and exponential notation.
const integer = ({ value }: TransformFnParams) =>
  typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
export const actions = [
  'DISCOUNT',
  'COLLECT_LATER',
  'REVIEW',
  'REVERT',
] as const;
export const agreements = ['VERBAL', 'WRITTEN', 'OTHER'] as const;

export class CommercialDecisionDto {
  @Transform(integer)
  @IsInt()
  @Min(1)
  @Max(2147483647)
  expected_version: number;

  @Matches(/^[0-9a-f]{64}$/)
  billing_revision: string;

  @IsIn(actions)
  action: (typeof actions)[number];

  @IsString()
  @Matches(/\S/)
  @MaxLength(500)
  reason: string;

  @ValidateIf((d, value) => d.action === 'DISCOUNT' || value !== undefined)
  @Transform(integer)
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  final_total?: number;

  @ValidateIf((d, value) => d.action === 'DISCOUNT' || value !== undefined)
  @IsIn(agreements)
  agreement_type?: (typeof agreements)[number];

  @ValidateIf(
    (d, value) =>
      ['DISCOUNT', 'REVERT'].includes(d.action) || value !== undefined,
  )
  @Transform(({ value }) => (value === 'true' ? true : value))
  @Equals(true)
  confirmed?: boolean;
}

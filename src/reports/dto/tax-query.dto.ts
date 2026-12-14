import { IsString, Matches } from 'class-validator';

export class TaxQueryDto {
  @IsString()
  @Matches(/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/)
  period: string;
}

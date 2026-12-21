import { IsISO8601, ValidateIf } from 'class-validator';
import { PartialType } from '@nestjs/swagger';
import { CreateClientDto } from './create-client.dto';

export class UpdateClientDto extends PartialType(CreateClientDto, {
  skipNullProperties: false,
}) {
  @ValidateIf((_, value) => value !== undefined)
  @IsISO8601()
  expected_updated_at?: string;
}

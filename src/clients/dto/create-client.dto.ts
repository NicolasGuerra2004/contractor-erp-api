import {
  IsBoolean,
  IsEmail,
  ValidateIf,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { IsChileanRut } from '../../common/decorators/is-chilean-rut.decorator';

export class CreateClientDto {
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  requires_order?: boolean;

  @IsString()
  @IsChileanRut()
  rut: string;

  @IsString()
  @IsNotEmpty()
  @MinLength(2)
  @MaxLength(150)
  name: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  phone?: string;
}

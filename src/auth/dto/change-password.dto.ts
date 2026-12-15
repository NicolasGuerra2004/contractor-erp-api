import { IsString, MaxLength, MinLength } from 'class-validator';

export class ChangePasswordDto {
  @IsString()
  @MinLength(6)
  @MaxLength(50)
  currentPassword: string;

  @IsString()
  @MinLength(8)
  @MaxLength(50)
  newPassword: string;
}

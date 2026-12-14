import { IsInt, IsNotEmpty, IsString, IsUUID, Min } from 'class-validator';

export class CreateMaterialAllocationDto {
  @IsUUID()
  project_id: string;

  @IsString()
  @IsNotEmpty()
  description: string;

  @IsInt()
  @Min(1)
  net_amount: number;
}
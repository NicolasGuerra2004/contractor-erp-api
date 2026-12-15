import { IsCivilDate } from '../../common/decorators/is-civil-date.decorator';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsPositive,
  IsString,
  IsUUID,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { PaymentModality } from '../enums/projects-payments.enum';
import { ProjectStatus } from '../enums/projects-status.enum';
import { CreateProjectDetailDto } from './create-project-details.dto';

export class CreateProjectDto {
  @IsUUID()
  client_id: string;

  @IsInt()
  @IsPositive()
  sheet: number;

  @IsString()
  @IsNotEmpty()
  title: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  work_place?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  assignee?: string;

  @IsCivilDate()
  date: string;

  @ValidateIf((_, value) => value !== undefined)
  @IsEnum(ProjectStatus)
  status?: ProjectStatus;

  @ValidateIf((_, value) => value !== undefined)
  @IsEnum(PaymentModality)
  payment_modality?: PaymentModality;

  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(0)
  total_cost?: number;

  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(0)
  general_expenses?: number;

  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(0)
  utilities?: number;

  @IsInt()
  @Min(0)
  total_net: number;

  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateProjectDetailDto)
  details?: CreateProjectDetailDto[];
}

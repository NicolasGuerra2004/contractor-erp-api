import { Type } from 'class-transformer';
import {
  IsArray,
  IsDate,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsPositive,
  IsString,
  IsUUID,
  Min,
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

  @Type(() => Date)
  @IsDate()
  date: Date;

  @IsOptional()
  @IsEnum(ProjectStatus)
  status?: ProjectStatus = ProjectStatus.PENDING;

  @IsOptional()
  @IsEnum(PaymentModality)
  payment_modality?: PaymentModality = PaymentModality.SINGLE_PAYMENT;

  @IsOptional()
  @IsInt()
  @Min(0)
  total_cost?: number = 0;

  @IsOptional()
  @IsInt()
  @Min(0)
  general_expenses?: number = 0;

  @IsOptional()
  @IsInt()
  @Min(0)
  utilities?: number = 0;

  @IsInt()
  @Min(0)
  total_net: number;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  pdf_path?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateProjectDetailDto)
  details?: CreateProjectDetailDto[];
}